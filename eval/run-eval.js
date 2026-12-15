'use strict';

/**
 * Evaluation: rules against hand-worked labels, and LLM narration against the checks.
 *
 *   node eval/run-eval.js [--model qwen2.5:1.5b] [--base-url http://127.0.0.1:11434] [--rules-only]
 *                         [--baseline eval/results/qwen2.5_1.5b.json] [--out-dir DIR]
 *   node eval/run-eval.js --regrade eval/results/<model>.json
 *
 * --regrade re-checks the stored accepted narratives with the current checks, without
 * calling a model, and prints which ones would now be rejected. Use it when a check is
 * tightened: it separates the effect of the check from run-to-run model variation.
 * It only re-checks accepted rows; a rejected row's verdict field isn't stored.
 *
 * If eval/labels/<model>.json exists, every accepted narrative is looked up there by case
 * and exact text, and the run reports how many accepted narratives are correct, vague,
 * wrong or not yet labelled. Acceptance alone says nothing about whether the text is right.
 *
 * With --baseline it is a gate: exits 1 if any rule label fails, or if holdout acceptance
 * falls more than GATE_DROP_POINTS below the baseline's. One holdout case is 8.3 points,
 * so a single case of run-to-run model variation passes and two do not. It also fails if
 * any narrative labelled wrong is accepted.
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
const { createOllamaGenerator, PROMPT_VERSION } = require('../src/services/ollama');
const { createWellControlState } = require('../src/utils/wellcontrol');
const { createTrendState } = require('../src/utils/drilling-trends');

function arg(name, fallback) {
    const i = process.argv.indexOf(`--${name}`);
    return i > -1 ? process.argv[i + 1] : fallback;
}

const GATE_DROP_POINTS = 10;

/** Labels for a model, keyed "id\u0000narrative", or null when there are none. */
function loadLabels(model, dir = path.join(__dirname, 'labels')) {
    const file = path.join(dir, `${model.replace(/[^\w.-]+/g, '_')}.json`);
    if (!fs.existsSync(file)) return null;
    const { labels } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new Map(labels.map((l) => [`${l.id}\u0000${l.narrative}`, l]));
}

/** What the accepted narratives actually were, by label. */
function labelReport(results, labels) {
    const counts = { correct: 0, vague: 0, wrong: 0, unlabelled: 0 };
    const wrongAccepted = [];
    for (const r of results.filter((x) => x.status === 'accepted')) {
        const l = labels.get(`${r.id}\u0000${r.narrative}`);
        counts[l ? l.label : 'unlabelled'] += 1;
        if (l?.label === 'wrong') wrongAccepted.push(r.id);
    }
    const labelled = counts.correct + counts.vague + counts.wrong;
    return {
        ...counts,
        false_accept_rate: labelled ? Number((counts.wrong / labelled).toFixed(3)) : null,
        wrong_accepted: wrongAccepted,
    };
}

/** Compare a run's summary with a baseline summary. Returns the list of failures. */
function gate(summary, baseline) {
    const failures = [];
    if (summary.labels?.wrong_accepted?.length) {
        failures.push(`accepted narratives labelled wrong: ${summary.labels.wrong_accepted.join(', ')}`);
    }
    if (summary.rules_correct !== summary.cases) {
        failures.push(`rules matched ${summary.rules_correct}/${summary.cases} labels`);
    }
    for (const set of ['dev', 'holdout']) {
        const now = summary.by_set[set]?.accepted_rate;
        const was = baseline.by_set?.[set]?.accepted_rate;
        if (set === 'holdout' && now !== undefined && was !== undefined && (was - now) * 100 > GATE_DROP_POINTS) {
            failures.push(`holdout acceptance fell from ${(was * 100).toFixed(0)} % to ${(now * 100).toFixed(0)} %`);
        }
    }
    return failures;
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

function regrade(file) {
    const { results } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const byId = Object.fromEntries(evaluateRules().map((r) => [r.id, r]));
    const changed = [];
    for (const r of results.filter((x) => x.status === 'accepted')) {
        const a = byId[r.id].assessment;
        const check = checkNarrative({ verdict: a.is_ilt ? 'ilt' : 'no_ilt', narrative: r.narrative }, a, buildFacts(a));
        if (!check.ok) changed.push({ id: r.id, set: r.set, now: `rejected_${check.reason}`, narrative: r.narrative });
    }
    const out = { accepted_before: results.filter((x) => x.status === 'accepted').length, changed };
    const labels = loadLabels(JSON.parse(fs.readFileSync(file, 'utf8')).summary.model);
    if (labels) {
        const rejected = new Set(changed.map((c) => c.id));
        out.labels_before = labelReport(results, labels);
        out.labels_after = labelReport(
            results.map((r) => (rejected.has(r.id) ? { ...r, status: 'rejected' } : r)),
            labels
        );
    }
    return out;
}

async function main() {
    const regradeFile = arg('regrade', null);
    if (regradeFile) {
        const out = regrade(regradeFile);
        console.log(JSON.stringify(out, null, 2));
        return;
    }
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
        prompt_version: PROMPT_VERSION,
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
        labels: (() => {
            const labels = loadLabels(model);
            return labels ? labelReport(results, labels) : null;
        })(),
        mean_tokens: {
            prompt: Math.round(results.reduce((s, r) => s + (r.tokens.prompt || 0), 0) / results.length),
            completion: Math.round(results.reduce((s, r) => s + (r.tokens.completion || 0), 0) / results.length),
        },
    };

    const outDir = arg('out-dir', path.join(__dirname, 'results'));
    fs.mkdirSync(outDir, { recursive: true });
    const base = path.join(outDir, model.replace(/[^\w.-]+/g, '_'));
    fs.writeFileSync(`${base}.json`, JSON.stringify({ summary, results }, null, 2) + '\n');
    const md = [
        `# Eval: ${model}`,
        '',
        `Run ${summary.run_at}, prompt version \`${PROMPT_VERSION}\`. ${summary.cases} labelled windows. Rules matched the hand-worked label in ${rulesPass}/${rows.length}.`,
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
        summary.labels
            ? `Accepted narratives by label (eval/labels): ${summary.labels.correct} correct, ${summary.labels.vague} vague, ${summary.labels.wrong} wrong, ${summary.labels.unlabelled} not yet labelled.`
            : 'No labels for this model, so accepted narratives are unchecked by hand.',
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

    const baselinePath = arg('baseline', null);
    if (baselinePath) {
        const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')).summary;
        const failures = gate(summary, baseline);
        if (failures.length) {
            console.error(`\nEVAL GATE FAILED against ${baselinePath}:\n  ${failures.join('\n  ')}`);
            process.exit(1);
        }
        console.log(`\nEval gate passed against ${baselinePath}.`);
    }
}

if (require.main === module) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}

module.exports = { evaluateRules, gate, regrade, loadLabels, labelReport, GATE_DROP_POINTS };
