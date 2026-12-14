'use strict';

/**
 * Evaluation: rules against hand-worked labels, and LLM narration against the checks.
 *
 *   node eval/run-eval.js [--model qwen2.5:1.5b] [--base-url http://127.0.0.1:11434] [--rules-only]
 *
 * For every labelled case it records whether the rules got it right (they must, every time),
 * then asks the model to narrate and records accepted / rejected (and why) / timeout, latency
 * and token counts. Writes eval/results/<model>.json and .md.
 */

const fs = require('node:fs');
const path = require('node:path');
const { CASES, HOLDOUT } = require('./cases');
const { DEFAULT_SOP } = require('../src/config');
const { telemetrySchema } = require('../src/schemas');
const { buildAssessment } = require('../src/services/assessment');
const { buildFacts, checkNarrative } = require('../src/services/narrator');
const { createOllamaGenerator } = require('../src/services/ollama');
const { createWellControlState } = require('../src/utils/wellcontrol');
const { createTrendState } = require('../src/utils/drilling-trends');

function arg(name, fallback) {
    const i = process.argv.indexOf(`--${name}`);
    return i > -1 ? process.argv[i + 1] : fallback;
}

function percentile(values, p) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** Rules only: every case must match its label. Returns per-case rows. */
function evaluateRules() {
    const tagged = [...CASES.map((c) => [...c, 'dev']), ...HOLDOUT.map((c) => [...c, 'holdout'])];
    return tagged.map(([id, window, expected, set]) => {
        const parsed = telemetrySchema.safeParse(window);
        if (!parsed.success) return { id, set, valid: false, rules_ok: false, issues: parsed.error.issues };
        const a = buildAssessment(parsed.data, DEFAULT_SOP, { wellControl: createWellControlState(), trends: createTrendState() });
        const rulesOk =
            a.is_ilt === expected.is_ilt && a.ilt_duration_seconds === expected.ilt_seconds && a.well_control_status === expected.wc;
        return {
            id,
            set,
            valid: true,
            rules_ok: rulesOk,
            expected,
            got: { is_ilt: a.is_ilt, ilt_seconds: a.ilt_duration_seconds, wc: a.well_control_status },
            assessment: a,
        };
    });
}

async function main() {
    const model = arg('model', process.env.OLLAMA_MODEL_NAME || 'qwen2.5:1.5b');
    const baseUrl = arg('base-url', process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434');
    const timeoutMs = Number(arg('timeout-ms', 60000));
    const rows = evaluateRules();
    const rulesPass = rows.filter((r) => r.rules_ok).length;
    console.log(`Rules: ${rulesPass}/${rows.length} cases match their labels`);
    if (process.argv.includes('--rules-only')) process.exit(rulesPass === rows.length ? 0 : 1);

    const generate = createOllamaGenerator({ baseUrl, model });
    const results = [];
    for (const row of rows.filter((r) => r.valid)) {
        const facts = buildFacts(row.assessment);
        const started = Date.now();
        let status;
        let narrative = null;
        let tokens = {};
        try {
            const out = await generate(facts, AbortSignal.timeout(timeoutMs));
            tokens = { prompt: out.prompt_tokens, completion: out.completion_tokens };
            const check = checkNarrative(out.output, row.assessment, facts);
            status = check.ok ? 'accepted' : `rejected_${check.reason}`;
            narrative = out.output?.narrative ?? null;
        } catch (err) {
            status = /timeout|abort/i.test(err.name + err.message) ? 'timeout' : 'unavailable';
        }
        const latency = Date.now() - started;
        results.push({ id: row.id, set: row.set, rules_ok: row.rules_ok, status, latency_ms: latency, tokens, narrative });
        console.log(`${row.id.padEnd(28)} ${status.padEnd(28)} ${String(latency).padStart(6)} ms  ${narrative ?? ''}`);
    }

    // The first call includes model load time; report it separately.
    const warm = results.slice(1).map((r) => r.latency_ms);
    const tally = (rs) => rs.reduce((acc, r) => ((acc[r.status] = (acc[r.status] || 0) + 1), acc), {});
    const counts = tally(results);
    const bySet = Object.fromEntries(
        ['dev', 'holdout'].map((set) => {
            const rs = results.filter((r) => r.set === set);
            return [
                set,
                { cases: rs.length, narration: tally(rs), accepted_rate: Number(((tally(rs).accepted || 0) / rs.length).toFixed(3)) },
            ];
        })
    );
    const summary = {
        model,
        run_at: new Date().toISOString(),
        host: arg('host-note', process.env.EVAL_HOST_NOTE || 'not recorded'),
        cases: results.length,
        rules_correct: rulesPass,
        narration: counts,
        by_set: bySet,
        accepted_rate: Number(((counts.accepted || 0) / results.length).toFixed(3)),
        latency_ms: {
            first_call: results[0]?.latency_ms ?? null,
            p50: percentile(warm, 50),
            p95: percentile(warm, 95),
            max: Math.max(...warm),
        },
        mean_tokens: {
            prompt: Math.round(results.reduce((s, r) => s + (r.tokens.prompt || 0), 0) / results.length),
            completion: Math.round(results.reduce((s, r) => s + (r.tokens.completion || 0), 0) / results.length),
        },
    };

    const outDir = path.join(__dirname, 'results');
    fs.mkdirSync(outDir, { recursive: true });
    const base = path.join(outDir, model.replace(/[^\w.-]+/g, '_'));
    fs.writeFileSync(`${base}.json`, JSON.stringify({ summary, results }, null, 2) + '\n');
    const md = [
        `# Eval: ${model}`,
        '',
        `Run ${summary.run_at}. ${summary.cases} labelled windows. Rules matched the hand-worked label in ${rulesPass}/${rows.length}.`,
        '',
        'The narrative checks were tuned on the dev set. The holdout set was written afterwards and never used for tuning.',
        '',
        '| Set | Cases | Narration outcomes | Accepted |',
        '|---|---|---|---|',
        ...Object.entries(bySet).map(
            ([k, v]) =>
                `| ${k} | ${v.cases} | ${Object.entries(v.narration)
                    .map(([a, b]) => `${a} ${b}`)
                    .join(', ')} | ${(v.accepted_rate * 100).toFixed(0)} % |`
        ),
        '',
        `Latency: first call ${summary.latency_ms.first_call} ms (includes model load); after that p50 ${summary.latency_ms.p50} ms, p95 ${summary.latency_ms.p95} ms, max ${summary.latency_ms.max} ms.`,
        `Mean tokens per call: ${summary.mean_tokens.prompt} prompt, ${summary.mean_tokens.completion} completion.`,
        '',
        '| Set | Case | Rules | Narration | ms | Model text |',
        '|---|---|---|---|---|---|',
        ...results.map(
            (r) =>
                `| ${r.set} | ${r.id} | ${r.rules_ok ? 'ok' : 'WRONG'} | ${r.status} | ${r.latency_ms} | ${(r.narrative || '').replace(/\|/g, '\\|')} |`
        ),
        '',
    ].join('\n');
    fs.writeFileSync(`${base}.md`, md);
    console.log(`\n${JSON.stringify(summary, null, 2)}\nWrote ${base}.json and ${base}.md`);
}

if (require.main === module) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}

module.exports = { evaluateRules };
