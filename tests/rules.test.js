'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateSopRules, sampleSpanSeconds } = require('../src/services/rules');
const { makeWindow, repeat, sop } = require('./helpers');

describe('SOP rules', () => {
    it('drilling within SOP is not ILT', () => {
        const r = evaluateSopRules(makeWindow('drilling', repeat(6)), sop());
        assert.equal(r.is_ilt, false);
        assert.equal(r.ilt_duration_seconds, 0);
        assert.equal(r.actual_state, 'drilling');
        assert.match(r.justification, /WOB 18 klbs is ≥ minimum 5 klbs/);
    });

    it('drilling below SOP is ILT for the whole sample span, not capped at the connection limit', () => {
        // 360 samples × 10 s = 3600 s; old code capped this at 180 s
        const r = evaluateSopRules(makeWindow('drilling', repeat(360, { wob_klbs: 2 })), sop());
        assert.equal(r.is_ilt, true);
        assert.equal(r.ilt_duration_seconds, 3600);
        assert.equal(r.actual_state, 'drilling_below_sop');
        assert.match(r.justification, /WOB 2 klbs is < minimum 5 klbs/);
    });

    it('a parameter exactly at the minimum passes (≥)', () => {
        const r = evaluateSopRules(makeWindow('drilling', [{ wob_klbs: 5, rpm: 20, flow_in_gpm: 100 }]), sop());
        assert.equal(r.is_ilt, false);
    });

    it('a short pumps-off connection is not ILT (old code charged a flat 180 s)', () => {
        const r = evaluateSopRules(makeWindow('connection', repeat(3, { wob_klbs: 0, rpm: 0, flow_in_gpm: 0 })), sop());
        assert.equal(r.sample_span_seconds, 30);
        assert.equal(r.is_ilt, false);
        assert.equal(r.ilt_duration_seconds, 0);
    });

    it('a slow connection is ILT by the time over the limit', () => {
        // 25 samples × 10 s = 250 s; 250 − 180 = 70 s
        const r = evaluateSopRules(makeWindow('connection', repeat(25, { wob_klbs: 0, rpm: 0, flow_in_gpm: 0 })), sop());
        assert.equal(r.is_ilt, true);
        assert.equal(r.ilt_duration_seconds, 70);
        assert.equal(r.actual_state, 'slow_connection');
        assert.match(r.justification, /Connection time 250 s is > maximum 180 s/);
    });

    it('circulating below minimum flow is ILT', () => {
        const r = evaluateSopRules(makeWindow('circulating', repeat(6, { flow_in_gpm: 60, wob_klbs: 0, rpm: 0 })), sop());
        assert.equal(r.is_ilt, true);
        assert.equal(r.ilt_duration_seconds, 60);
    });

    it('trips and other operations have no time rule', () => {
        const r = evaluateSopRules(makeWindow('trip_out', repeat(3, { wob_klbs: 0 })), sop());
        assert.equal(r.is_ilt, false);
        assert.equal(r.checks.length, 0);
    });

    it('sample span never exceeds the declared window', () => {
        const w = makeWindow('drilling', repeat(3));
        w.metadata.window_end = new Date(Date.parse(w.metadata.window_start) + 15000).toISOString();
        assert.equal(sampleSpanSeconds(w), 15);
    });
});
