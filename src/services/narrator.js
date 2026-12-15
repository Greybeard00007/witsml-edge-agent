'use strict';

/**
 * Optional LLM narration.
 *
 * The rules have already decided and alerted by the time a window reaches this queue.
 * The model is asked for a short explanation for the driller, plus the verdict it reads
 * from the facts. Its answer is accepted only if:
 *   1. it is well-formed JSON with a verdict and a narrative of sensible length,
 *   2. the verdict matches the rules' verdict,
 *   3. its wording agrees with the verdict ("outside SOP" only when the rules said so),
 *   4. every number it quotes appears in the facts, with the same unit when it gives one,
 *   5. it doesn't flip the direction of any threshold comparison, or call a passed check
 *      failed (or a failed check passed).
 * These checks catch the failure modes measured in eval/ (see eval/results). They reduce
 * wrong narratives; they can't prove a narrative right, which is why it is advisory text.
 * Otherwise the narrative is discarded and the reason recorded. The model never changes
 * a decision, a number, or an alert.
 *
 * The queue is bounded (excess windows are skipped, not buffered) and every model call
 * has a timeout, so a slow or hung model can't stall anything else.
 */

const { z } = require('zod');

/** Bump when buildFacts changes what the model is shown; it is part of PROMPT_VERSION. */
const FACTS_TEMPLATE_ID = 'facts-v1';

const MAX_NARRATIVE_CHARS = 500;

/** The shape the model must return. Extra keys are dropped, not rejected. */
const narrationSchema = z.object({
    verdict: z.enum(['ilt', 'no_ilt']),
    narrative: z
        .string()
        .refine((s) => s.trim().length >= 10, 'too short')
        .refine((s) => s.length <= MAX_NARRATIVE_CHARS, 'too long'),
});

/** After this many timeouts in a row, stop calling the model for CIRCUIT_OPEN_MS. */
const CIRCUIT_TIMEOUTS = 3;
const CIRCUIT_OPEN_MS = 5 * 60 * 1000;

const NUMBER_RE = /-?\$?\d[\d,]*(?:\.\d+)?/g;
const BELOW_RE = /\b(below|less than|under|short of|lower than|insufficient|too low|within)\b|<|≤/i;
const ABOVE_RE = /\b(above|exceed\w*|greater than|over|higher than|meets?|met|satisf\w*|beyond|too long)\b|>|≥/i;
/** The facts the model sees: plain sentences built from the assessment, nothing else. */
function buildFacts(a) {
    const facts = [
        a.is_ilt
            ? `Result: OUTSIDE SOP for ${a.ilt_duration_seconds} s, costing about $${a.ilt_cost_usd}.`
            : 'Result: WITHIN SOP, no lost time.',
    ];
    const passed = a.checks.filter((c) => c.ok);
    const failed = a.checks.filter((c) => !c.ok);
    if (failed.length) facts.push(`Failed checks: ${failed.map((c) => c.text).join('; ')}.`);
    if (passed.length) facts.push(`Passed checks: ${passed.map((c) => c.text).join('; ')}.`);
    if (a.checks.length === 0) facts.push(`No SOP time rule applies to ${a.declared_op}.`);
    if (a.well_control_status !== 'normal') {
        facts.push(
            `Separate well control flag (not part of the SOP result): ${a.well_control_status}. ${a.well_control.diagnostic_summary}.`
        );
    }
    return facts;
}

function numbersIn(text) {
    return (String(text).match(NUMBER_RE) || []).map((s) => Number(s.replace(/[$,]/g, ''))).filter(Number.isFinite);
}

function isGrounded(n, factNumbers) {
    return factNumbers.some((f) => Math.abs(n - f) <= Math.max(0.051, Math.abs(f) * 0.005) || Math.round(f) === n);
}

const UNIT_ALIASES = { seconds: 's', second: 's', sec: 's', secs: 's', 'ft/h': 'ft/hr' };
const PAIR_RE = /(-?\$?\d[\d,]*(?:\.\d+)?)\s*(klbs|rpm|gpm|ft\/hr|ft\/h|bbl|psi|ppg|units|seconds|second|secs|sec|s)\b/gi;

/** (number, unit) pairs, e.g. "90 ft/hr" gives { n: 90, unit: 'ft/hr' }. */
function pairsIn(text) {
    return [...String(text).matchAll(PAIR_RE)].map((m) => ({
        n: Number(m[1].replace(/[$,]/g, '')),
        unit: UNIT_ALIASES[m[2].toLowerCase()] || m[2].toLowerCase(),
    }));
}

const WELL_CONTROL_RE = /\b(kick|influx|loss(es)?|lost circulation|well control|flow out|pit|washout|pack-?off|ecd)\b/i;
/**
 * A flag has to be named, not just mentioned. "The well control flag was a separate
 * warning" passed WELL_CONTROL_RE on two lost-circulation windows and told the driller
 * nothing. No trailing \b: "kick_warning" should count as naming a kick.
 */
/** Denying a flag that is raised: "there was no well control flag" on a kick window. */
const DENIES_FLAG_RE =
    /\b(no|without any|did not (encounter|have|see|show)( a| any)?|there (was|were) no)\s+(well control|kick|influx|loss|losses|lost circulation|flag)/i;
const NAMED_CONDITION = {
    kick_warning: /\b(kick|influx|gain|flow out exceed)/i,
    lost_circulation: /\b(loss|losses|lost|losing|flow in exceed)/i,
    washout_risk: /\bwashout/i,
    packoff_risk: /\bpack-?off/i,
    ecd_limit: /\becd\b/i,
};
const OUTSIDE_RE = /\b(outside|not within|violat\w*|non-?compliant)\b/i;
const WITHIN_RE = /(?<!not )\bwithin\b|\bcompliant\b|\bno lost time\b/i;
const CHECK_WORDS = {
    WOB: /\b(wob|weight on bit)\b/i,
    RPM: /\b(rpm|rotary speed)\b/i,
    Flow: /\bflow\b(?! out)/i,
    'Connection time': /\bconnection\b/i,
};
const BAD_FOR = {
    min: /\b(below|less than|under|insufficient|too low|short of|not (been )?met|not meet|fail\w*|outside)\b/i,
    max: /\b(exceed\w*|over|longer than|too long|outside|above)\b/i,
};
const GOOD_FOR = {
    min: /(?<!not )(?<!not been )\b(meets?|met)\b|\b(above|satisf\w*|sufficient)\b/i,
    max: /\b(within|under|below|less than|shorter than)\b/i,
};

function sentences(text) {
    return String(text)
        .split(/(?<=[.;!?])\s+/)
        .filter(Boolean);
}

/** Returns { ok: true } or { ok: false, reason }. */
function checkNarrative(output, assessment, facts) {
    const parsed = narrationSchema.safeParse(output);
    if (!parsed.success) return { ok: false, reason: 'format' };
    const { verdict, narrative } = parsed.data;
    if ((verdict === 'ilt') !== assessment.is_ilt) return { ok: false, reason: 'verdict_mismatch' };

    if (assessment.well_control_status !== 'normal') {
        const named = NAMED_CONDITION[assessment.well_control_status] ?? WELL_CONTROL_RE;
        if (DENIES_FLAG_RE.test(narrative)) return { ok: false, reason: 'contradiction' };
        if (!named.test(narrative)) return { ok: false, reason: 'omitted_well_control' };
    }

    const outside = OUTSIDE_RE.test(narrative);
    const within = WITHIN_RE.test(narrative);
    if ((!assessment.is_ilt && outside) || (assessment.is_ilt && within && !outside)) {
        return { ok: false, reason: 'verdict_mismatch' };
    }

    const factText = facts.join(' ');
    const factNumbers = numbersIn(factText);
    if (numbersIn(narrative).some((n) => !isGrounded(n, factNumbers))) return { ok: false, reason: 'ungrounded_number' };
    const factPairs = pairsIn(factText);
    if (pairsIn(narrative).some((p) => !factPairs.some((f) => f.unit === p.unit && isGrounded(p.n, [f.n])))) {
        return { ok: false, reason: 'ungrounded_number' };
    }

    for (const check of assessment.checks) {
        const nameRe = CHECK_WORDS[check.name];
        for (const sentence of sentences(narrative)) {
            if (nameRe && nameRe.test(sentence)) {
                const bad = BAD_FOR[check.kind].test(sentence);
                const good = GOOD_FOR[check.kind].test(sentence);
                if ((check.ok && bad && !good) || (!check.ok && good && !bad)) return { ok: false, reason: 'contradiction' };
            }
            // Numeric direction: value and threshold quoted together with the wrong comparison.
            const nums = numbersIn(sentence);
            if (!nums.some((n) => isGrounded(n, [check.value])) || !nums.some((n) => isGrounded(n, [check.threshold]))) continue;
            const saysBelow = BELOW_RE.test(sentence);
            const saysAbove = ABOVE_RE.test(sentence);
            const okDirectionAbove = check.kind === 'min';
            const claimsOk = okDirectionAbove ? saysAbove && !saysBelow : saysBelow && !saysAbove;
            const claimsBad = okDirectionAbove ? saysBelow && !saysAbove : saysAbove && !saysBelow;
            if ((check.ok && claimsBad) || (!check.ok && claimsOk)) return { ok: false, reason: 'contradiction' };
        }
    }
    return { ok: true };
}

function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`narration timed out after ${ms} ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * @param {object} opts
 * @param {(facts: string[], signal: AbortSignal) => Promise<{output: object}>} opts.generate  model call
 * @param {string} opts.model
 * @param {number} opts.timeoutMs
 * @param {number} opts.queueMax
 * @param {(assessment, result) => void|Promise<void>} opts.onResult
 * @param {object} [opts.metrics]
 */
function createNarrator({ generate, model, timeoutMs, queueMax, onResult, metrics, now = Date.now }) {
    const queue = [];
    // Circuit breaker: a hung model would otherwise cost timeoutMs on every window.
    let consecutiveTimeouts = 0;
    let circuitOpenUntil = 0;
    let busy = false;
    let idleWaiters = [];

    const setDepth = () => metrics?.narrationQueueDepth.set(queue.length + (busy ? 1 : 0));

    async function narrateOne(assessment) {
        if (now() < circuitOpenUntil) {
            const result = { status: 'skipped_circuit_open', narrative: null, model, latency_ms: 0 };
            metrics?.narrationsTotal.inc({ status: result.status });
            await onResult(assessment, result);
            return result;
        }
        const facts = buildFacts(assessment);
        const started = Date.now();
        const controller = new AbortController();
        let result;
        let call = {};
        try {
            call = await withTimeout(generate(facts, controller.signal), timeoutMs);
            const { output } = call;
            const verdict = checkNarrative(output, assessment, facts);
            result = verdict.ok
                ? { status: 'accepted', narrative: output.narrative.trim() }
                : { status: `rejected_${verdict.reason}`, narrative: null, rejected_text: output?.narrative ?? null };
        } catch (err) {
            controller.abort();
            result = { status: /timed out/.test(err.message) ? 'timeout' : 'unavailable', narrative: null, error: err.message };
        }
        if (result.status === 'timeout') {
            consecutiveTimeouts += 1;
            if (consecutiveTimeouts >= CIRCUIT_TIMEOUTS) {
                circuitOpenUntil = now() + CIRCUIT_OPEN_MS;
                consecutiveTimeouts = 0;
            }
        } else {
            consecutiveTimeouts = 0;
        }
        result.model = model;
        result.latency_ms = Date.now() - started;
        // Which prompt wrote this, and what it cost. Null when the call never returned.
        result.prompt_version = call.prompt_version ?? null;
        result.prompt_tokens = call.prompt_tokens ?? null;
        result.completion_tokens = call.completion_tokens ?? null;
        metrics?.narrationDuration.observe({ model, status: result.status }, result.latency_ms / 1000);
        metrics?.narrationsTotal.inc({ status: result.status });
        if (result.prompt_tokens) metrics?.narrationTokens.inc({ kind: 'prompt' }, result.prompt_tokens);
        if (result.completion_tokens) metrics?.narrationTokens.inc({ kind: 'completion' }, result.completion_tokens);
        await onResult(assessment, result);
        return result;
    }

    async function drain() {
        if (busy) return;
        busy = true;
        while (queue.length > 0) {
            const item = queue.shift();
            setDepth();
            try {
                await narrateOne(item);
            } catch {
                // onResult failures must not stop the queue
            }
        }
        busy = false;
        setDepth();
        idleWaiters.forEach((resolve) => resolve());
        idleWaiters = [];
    }

    return {
        /** Returns false (and records why) when the queue is full. */
        enqueue(assessment) {
            if (queue.length >= queueMax) {
                metrics?.narrationsTotal.inc({ status: 'skipped_queue_full' });
                return false;
            }
            queue.push(assessment);
            setDepth();
            drain();
            return true;
        },
        status() {
            return { queued: queue.length, processing: busy, max: queueMax, model, circuit_open: now() < circuitOpenUntil };
        },
        /** Resolves when the queue is empty. For tests and the eval. */
        idle() {
            return !busy && queue.length === 0 ? Promise.resolve() : new Promise((r) => idleWaiters.push(r));
        },
        narrateOne,
    };
}

module.exports = {
    createNarrator,
    checkNarrative,
    buildFacts,
    numbersIn,
    narrationSchema,
    FACTS_TEMPLATE_ID,
    CIRCUIT_TIMEOUTS,
    CIRCUIT_OPEN_MS,
};
