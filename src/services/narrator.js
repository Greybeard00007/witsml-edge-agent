'use strict';

/**
 * Optional LLM narration.
 *
 * The rules have already decided and alerted by the time a window reaches this queue.
 * The model is asked for a short explanation for the driller, plus the verdict it reads
 * from the facts. Its answer is accepted only if:
 *   1. it is well-formed JSON with a verdict and a narrative of sensible length,
 *   2. the verdict matches the rules' verdict,
 *   3. every number it quotes appears in the facts it was given,
 *   4. it doesn't flip the direction of any threshold comparison.
 * Otherwise the narrative is discarded and the reason recorded. The model never changes
 * a decision, a number, or an alert.
 *
 * The queue is bounded (excess windows are skipped, not buffered) and every model call
 * has a timeout, so a slow or hung model can't stall anything else.
 */

const NUMBER_RE = /-?\$?\d[\d,]*(?:\.\d+)?/g;
const BELOW_RE = /\b(below|less than|under|short of|lower than|insufficient|too low|within)\b|<|≤/i;
const ABOVE_RE = /\b(above|exceed\w*|greater than|over|higher than|meets?|met|satisf\w*|beyond|too long)\b|>|≥/i;
const MAX_NARRATIVE_CHARS = 500;

/** The facts the model sees: plain sentences built from the assessment, nothing else. */
function buildFacts(a) {
    const facts = a.checks.map((c) => c.text);
    facts.push(
        a.is_ilt ? `Verdict: outside SOP for ${a.ilt_duration_seconds} s, costing about $${a.ilt_cost_usd}.` : 'Verdict: within SOP.'
    );
    if (a.well_control_status !== 'normal') {
        facts.push(`Well control flag: ${a.well_control_status}. ${a.well_control.diagnostic_summary}`);
    }
    if (a.rop_fphr !== null) facts.push(`Measured ROP ${a.rop_fphr} ft/hr.`);
    return facts;
}

function numbersIn(text) {
    return (String(text).match(NUMBER_RE) || []).map((s) => Number(s.replace(/[$,]/g, ''))).filter(Number.isFinite);
}

function isGrounded(n, factNumbers) {
    return factNumbers.some((f) => Math.abs(n - f) <= Math.max(0.051, Math.abs(f) * 0.005) || Math.round(f) === n);
}

function sentences(text) {
    return String(text)
        .split(/(?<=[.;!?])\s+/)
        .filter(Boolean);
}

/** Returns { ok: true } or { ok: false, reason }. */
function checkNarrative(output, assessment, facts) {
    if (!output || typeof output !== 'object') return { ok: false, reason: 'format' };
    const { verdict, narrative } = output;
    if (!['ilt', 'no_ilt'].includes(verdict)) return { ok: false, reason: 'format' };
    if (typeof narrative !== 'string' || narrative.trim().length < 10 || narrative.length > MAX_NARRATIVE_CHARS) {
        return { ok: false, reason: 'format' };
    }
    if ((verdict === 'ilt') !== assessment.is_ilt) return { ok: false, reason: 'verdict_mismatch' };

    const factNumbers = numbersIn(facts.join(' '));
    const ungrounded = numbersIn(narrative).filter((n) => !isGrounded(n, factNumbers));
    if (ungrounded.length > 0) return { ok: false, reason: 'ungrounded_number' };

    for (const check of assessment.checks) {
        for (const sentence of sentences(narrative)) {
            const nums = numbersIn(sentence);
            const mentionsValue = nums.some((n) => isGrounded(n, [check.value]));
            const mentionsThreshold = nums.some((n) => isGrounded(n, [check.threshold]));
            if (!mentionsValue || !mentionsThreshold) continue;
            const saysBelow = BELOW_RE.test(sentence);
            const saysAbove = ABOVE_RE.test(sentence);
            // For a minimum, "ok" means at/above; for a maximum, "ok" means at/below.
            const okDirectionAbove = check.kind === 'min';
            const claimsOk = okDirectionAbove ? saysAbove && !saysBelow : saysBelow && !saysAbove;
            const claimsBad = okDirectionAbove ? saysBelow && !saysAbove : saysAbove && !saysBelow;
            if ((check.ok && claimsBad) || (!check.ok && claimsOk)) {
                return { ok: false, reason: 'contradiction' };
            }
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
function createNarrator({ generate, model, timeoutMs, queueMax, onResult, metrics }) {
    const queue = [];
    let busy = false;
    let idleWaiters = [];

    const setDepth = () => metrics?.narrationQueueDepth.set(queue.length + (busy ? 1 : 0));

    async function narrateOne(assessment) {
        const facts = buildFacts(assessment);
        const started = Date.now();
        const controller = new AbortController();
        let result;
        try {
            const { output } = await withTimeout(generate(facts, controller.signal), timeoutMs);
            const verdict = checkNarrative(output, assessment, facts);
            result = verdict.ok
                ? { status: 'accepted', narrative: output.narrative.trim() }
                : { status: `rejected_${verdict.reason}`, narrative: null, rejected_text: output?.narrative ?? null };
        } catch (err) {
            controller.abort();
            result = { status: /timed out/.test(err.message) ? 'timeout' : 'unavailable', narrative: null, error: err.message };
        }
        result.model = model;
        result.latency_ms = Date.now() - started;
        metrics?.narrationDuration.observe({ model, status: result.status }, result.latency_ms / 1000);
        metrics?.narrationsTotal.inc({ status: result.status });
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
            return { queued: queue.length, processing: busy, max: queueMax, model };
        },
        /** Resolves when the queue is empty. For tests and the eval. */
        idle() {
            return !busy && queue.length === 0 ? Promise.resolve() : new Promise((r) => idleWaiters.push(r));
        },
        narrateOne,
    };
}

module.exports = { createNarrator, checkNarrative, buildFacts, numbersIn };
