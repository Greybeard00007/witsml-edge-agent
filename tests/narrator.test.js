'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createNarrator, checkNarrative, buildFacts, CIRCUIT_TIMEOUTS, CIRCUIT_OPEN_MS } = require('../src/services/narrator');
const { createDb } = require('../src/services/db');
const { PROMPT_VERSION, SYSTEM_PROMPT } = require('../src/services/ollama');
const { buildAssessment } = require('../src/services/assessment');
const { createWellControlState } = require('../src/utils/wellcontrol');
const { createTrendState } = require('../src/utils/drilling-trends');
const { makeWindow, repeat, sop } = require('./helpers');

const assess = (w) => buildAssessment(w, sop(), { wellControl: createWellControlState(), trends: createTrendState() });
const normal = assess(makeWindow('drilling', repeat(3)));
const lowWob = assess(makeWindow('drilling', repeat(30, { wob_klbs: 2 })));

const check = (a, output) => checkNarrative(output, a, buildFacts(a));

describe('Narrative checks', () => {
    it('accepts a faithful narrative', () => {
        assert.deepEqual(
            check(lowWob, { verdict: 'ilt', narrative: 'WOB averaged 2 klbs, below the 5 klbs minimum, so 300 s were outside SOP.' }),
            { ok: true }
        );
        assert.deepEqual(
            check(normal, { verdict: 'no_ilt', narrative: 'WOB 18 klbs, RPM 125 and flow 400 gpm all meet their minimums.' }),
            {
                ok: true,
            }
        );
    });

    it('rejects a verdict that disagrees with the rules', () => {
        assert.equal(check(lowWob, { verdict: 'no_ilt', narrative: 'All parameters were fine this window.' }).reason, 'verdict_mismatch');
    });

    it('rejects a flipped inequality (the classic small-model error)', () => {
        const r = check(normal, { verdict: 'no_ilt', narrative: 'WOB 18 klbs is below the minimum of 5 klbs.' });
        assert.equal(r.reason, 'contradiction');
        const r2 = check(lowWob, { verdict: 'ilt', narrative: 'WOB 2 klbs exceeds the minimum of 5 klbs.' });
        assert.equal(r2.reason, 'contradiction');
    });

    it('rejects numbers that are not in the facts', () => {
        assert.equal(check(lowWob, { verdict: 'ilt', narrative: 'WOB was 3.7 klbs, costing about $900.' }).reason, 'ungrounded_number');
    });

    it('rejects garbage and over-long text', () => {
        assert.equal(check(normal, null).reason, 'format');
        assert.equal(check(normal, { verdict: 'maybe', narrative: 'Hmm, hard to say for sure.' }).reason, 'format');
        assert.equal(check(normal, { verdict: 'no_ilt', narrative: 'x'.repeat(600) }).reason, 'format');
    });

    it('facts contain only rule output, never raw telemetry text', () => {
        const facts = buildFacts(lowWob).join(' ');
        assert.match(facts, /WOB 2 klbs is < minimum 5 klbs/);
        assert.doesNotMatch(facts, /Rig-1|Well-1/);
    });
});

describe('Narrator queue', () => {
    const results = [];
    const onResult = (a, r) => results.push(r);

    it('stores accepted and rejected outcomes with latency and model', async () => {
        results.length = 0;
        const generate = async () => ({ output: { verdict: 'ilt', narrative: 'WOB 2 klbs is below the 5 klbs minimum.' } });
        const n = createNarrator({ generate, model: 'fake', timeoutMs: 200, queueMax: 5, onResult });
        n.enqueue(lowWob);
        n.enqueue(normal); // fake says "ilt" for a normal window → rejected
        await n.idle();
        assert.equal(results[0].status, 'accepted');
        assert.equal(results[1].status, 'rejected_verdict_mismatch');
        assert.equal(results[1].narrative, null);
        assert.equal(results[0].model, 'fake');
        assert.ok(results[0].latency_ms >= 0);
    });

    it('times out a hung model and moves on', async () => {
        results.length = 0;
        const generate = (facts, signal) =>
            new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
        const n = createNarrator({ generate, model: 'fake', timeoutMs: 50, queueMax: 5, onResult });
        n.enqueue(normal);
        n.enqueue(normal);
        await n.idle();
        assert.deepEqual(
            results.map((r) => r.status),
            ['timeout', 'timeout']
        );
    });

    it('reports an unreachable model as unavailable', async () => {
        results.length = 0;
        const n = createNarrator({
            generate: async () => {
                throw new Error('ECONNREFUSED');
            },
            model: 'fake',
            timeoutMs: 50,
            queueMax: 5,
            onResult,
        });
        n.enqueue(normal);
        await n.idle();
        assert.equal(results[0].status, 'unavailable');
    });

    it('is bounded: beyond queueMax, windows are skipped, not buffered', async () => {
        let release;
        const gate = new Promise((r) => (release = r));
        const generate = async () => {
            await gate;
            return { output: { verdict: 'no_ilt', narrative: 'All three parameters meet their minimums.' } };
        };
        const n = createNarrator({ generate, model: 'fake', timeoutMs: 1000, queueMax: 2, onResult: () => {} });
        const accepted = [n.enqueue(normal), n.enqueue(normal), n.enqueue(normal), n.enqueue(normal)];
        // first is taken by the worker, two fit in the queue, the fourth is refused
        assert.deepEqual(accepted, [true, true, true, false]);
        release();
        await n.idle();
    });
});

describe('Narrative checks: failures seen in the first qwen2.5:1.5b eval run', () => {
    const conn = assess(makeWindow('connection', repeat(9, { wob_klbs: 0, rpm: 0, flow_in_gpm: 0 })));
    const steady = assess(
        makeWindow(
            'drilling',
            Array.from({ length: 12 }, (_, i) => ({ hole_depth_ft: 10000 + i * 0.25 }))
        )
    );

    it('"not within the maximum ... outside SOP" on a short connection is rejected', () => {
        const r = check(conn, {
            verdict: 'no_ilt',
            narrative:
                'The connection time of 90 s is not within the maximum allowed 180 s, indicating it was outside the standard operating procedure.',
        });
        assert.equal(r.ok, false);
    });

    it('an invented limit with the wrong unit ("minimum 100 ft/hr") is rejected', () => {
        const r = check(steady, {
            verdict: 'no_ilt',
            narrative: 'The measured ROP of 90 ft/hr is below the minimum required of 100 ft/hr.',
        });
        assert.equal(r.reason, 'ungrounded_number');
    });

    it('calling passed checks failed is rejected', () => {
        const r = check(normal, { verdict: 'no_ilt', narrative: 'The window was outside the minimum RPM, flow, and WOB requirements.' });
        assert.equal(r.ok, false);
    });

    it('a correct within-SOP sentence still passes', () => {
        assert.deepEqual(
            check(conn, {
                verdict: 'no_ilt',
                narrative: 'The connection took 90 s, within the 180 s maximum, so the window was within SOP.',
            }),
            {
                ok: true,
            }
        );
    });

    it('"within SOP, but the minimum flow rate was not met" is rejected', () => {
        const circ = assess(makeWindow('circulating', repeat(12, { wob_klbs: 0, rpm: 60 })));
        const r = check(circ, {
            verdict: 'no_ilt',
            narrative: 'The flow rate check was WITHIN SOP, but the minimum flow rate was not met.',
        });
        assert.equal(r.reason, 'contradiction');
    });

    it('a narrative that leaves out a well control flag is rejected', () => {
        const loss = assess(makeWindow('drilling', repeat(12, { flow_out_gpm: 360 })));
        assert.equal(loss.well_control_status, 'lost_circulation');
        const r = check(loss, { verdict: 'no_ilt', narrative: 'The drilling performance checks were within the specified limits.' });
        assert.equal(r.reason, 'omitted_well_control');
    });
});

describe('Narration records which prompt wrote it and what it cost', () => {
    const good = { verdict: 'no_ilt', narrative: 'The window was within SOP with no lost time.' };

    it('the prompt version is a hash of the prompt, so changing the prompt changes it', () => {
        assert.match(PROMPT_VERSION, /^[0-9a-f]{12}$/);
        const crypto = require('node:crypto');
        const other = crypto.createHash('sha256').update(`${SYSTEM_PROMPT} changed\nfacts-v1`).digest('hex').slice(0, 12);
        assert.notEqual(other, PROMPT_VERSION);
    });

    it('version and tokens are carried onto the result', async () => {
        const results = [];
        const generate = async () => ({ output: good, prompt_version: 'abc123', prompt_tokens: 140, completion_tokens: 22 });
        const n = createNarrator({ generate, model: 'fake', timeoutMs: 200, queueMax: 5, onResult: (_, r) => results.push(r) });
        await n.narrateOne(normal);
        assert.equal(results[0].status, 'accepted');
        assert.deepEqual([results[0].prompt_version, results[0].prompt_tokens, results[0].completion_tokens], ['abc123', 140, 22]);
    });

    it('a call that never returned records nulls, not zeros', async () => {
        const results = [];
        const generate = () => new Promise(() => {});
        const n = createNarrator({ generate, model: 'fake', timeoutMs: 20, queueMax: 5, onResult: (_, r) => results.push(r) });
        await n.narrateOne(normal);
        assert.equal(results[0].status, 'timeout');
        assert.equal(results[0].prompt_tokens, null);
    });

    it('the database stores them', async () => {
        const calls = [];
        const db = createDb({ query: async (sql, params) => (calls.push({ sql, params }), { rows: [] }) });
        await db.updateNarration(7, '2026-12-15T00:00:00Z', {
            narrative: 'x',
            status: 'accepted',
            model: 'm',
            latency_ms: 5,
            prompt_version: 'abc123',
            prompt_tokens: 140,
            completion_tokens: 22,
        });
        assert.match(calls[0].sql, /narration_prompt_version = \$7/);
        assert.deepEqual(calls[0].params.slice(6), ['abc123', 140, 22]);
    });
});

describe('Output schema', () => {
    it('extra keys are ignored, a wrong verdict or a missing narrative is a format failure', () => {
        assert.equal(check(normal, { verdict: 'no_ilt', narrative: 'The window was within SOP.', confidence: 0.9 }).ok, true);
        assert.equal(check(normal, { verdict: 'maybe', narrative: 'The window was within SOP.' }).reason, 'format');
        assert.equal(check(normal, { verdict: 'no_ilt' }).reason, 'format');
        assert.equal(check(normal, { verdict: 'no_ilt', narrative: 'x'.repeat(501) }).reason, 'format');
        assert.equal(check(normal, null).reason, 'format');
    });
});

describe('Circuit breaker', () => {
    it(`after ${CIRCUIT_TIMEOUTS} timeouts in a row the model is skipped until the circuit closes`, async () => {
        let clock = 1_000_000;
        let calls = 0;
        const results = [];
        const generate = () => (calls++, new Promise(() => {}));
        const n = createNarrator({
            generate,
            model: 'fake',
            timeoutMs: 10,
            queueMax: 10,
            onResult: (_, r) => results.push(r.status),
            now: () => clock,
        });
        for (let i = 0; i < CIRCUIT_TIMEOUTS; i++) await n.narrateOne(normal);
        assert.equal(n.status().circuit_open, true);
        await n.narrateOne(normal);
        assert.equal(calls, CIRCUIT_TIMEOUTS, 'no model call while open');
        assert.equal(results.at(-1), 'skipped_circuit_open');
        clock += CIRCUIT_OPEN_MS;
        await n.narrateOne(normal);
        assert.equal(calls, CIRCUIT_TIMEOUTS + 1, 'tries the model again once closed');
    });

    it('a success between timeouts resets the count', async () => {
        let mode = 'hang';
        let calls = 0;
        const generate = () => {
            calls++;
            return mode === 'hang'
                ? new Promise(() => {})
                : Promise.resolve({ output: { verdict: 'no_ilt', narrative: 'Within SOP, no lost time.' } });
        };
        const n = createNarrator({ generate, model: 'fake', timeoutMs: 10, queueMax: 10, onResult: () => {} });
        for (let i = 0; i < CIRCUIT_TIMEOUTS - 1; i++) await n.narrateOne(normal);
        mode = 'ok';
        await n.narrateOne(normal);
        mode = 'hang';
        for (let i = 0; i < CIRCUIT_TIMEOUTS - 1; i++) await n.narrateOne(normal);
        assert.equal(n.status().circuit_open, false);
        assert.equal(calls, 2 * (CIRCUIT_TIMEOUTS - 1) + 1, 'every window still reached the model');
    });
});

describe('A raised flag must be named, never merely mentioned or denied (texts from the 2026-12-15 model runs)', () => {
    const loss = assess(makeWindow('drilling', repeat(12, { flow_out_gpm: 360 })));
    const kick = assess(makeWindow('drilling', repeat(12, { flow_out_gpm: 440 })));

    it('the fixture windows carry the flags they are meant to', () => {
        assert.equal(loss.well_control_status, 'lost_circulation');
        assert.equal(kick.well_control_status, 'kick_warning');
    });

    it('"the well control flag was a separate warning" does not name lost circulation (qwen2.5:1.5b)', () => {
        const r = check(loss, { verdict: 'no_ilt', narrative: 'The well control flag was a separate warning.' });
        assert.equal(r.reason, 'omitted_well_control');
    });

    it('denying a raised kick flag is a contradiction (qwen2.5:3b)', () => {
        for (const narrative of [
            'The driller passed all the checks within the Standard Operating Procedures (SOP) and there was no well control flag.',
            'The driller maintained all required checks within the established standards and did not encounter a well control issue.',
        ]) {
            assert.equal(check(kick, { verdict: 'no_ilt', narrative }).reason, 'contradiction', narrative);
        }
    });

    it('naming the condition passes, including "exceeding" and the raw status name', () => {
        for (const narrative of [
            'Within SOP. Separately, a kick warning: flow out exceeds flow in by 40 gpm (limit 25).',
            'Within SOP. Well control flag: kick_warning, with flow out exceeding flow in by 40 gpm.',
        ]) {
            assert.equal(check(kick, { verdict: 'no_ilt', narrative }).ok, true, narrative);
        }
        assert.equal(check(loss, { verdict: 'no_ilt', narrative: 'Within SOP, but the well is losing mud: lost circulation.' }).ok, true);
    });

    it('"no lost time" is not a denial of a flag', () => {
        assert.equal(
            check(kick, { verdict: 'no_ilt', narrative: 'No lost time. Kick warning: flow out exceeds flow in by 40 gpm.' }).ok,
            true
        );
    });
});
