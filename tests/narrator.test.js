'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createNarrator, checkNarrative, buildFacts } = require('../src/services/narrator');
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
