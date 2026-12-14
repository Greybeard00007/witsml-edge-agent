'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateDrillingTrends, createTrendState } = require('../src/utils/drilling-trends');
const { makeWindow, repeat, sop } = require('./helpers');

const mech = (mse) => ({ mse_psi: mse });

describe('Drilling trends', () => {
    it('a fresh bit run starts at MSE ratio 1.0 (old model read 33 %, T3)', () => {
        const r = evaluateDrillingTrends(makeWindow('drilling', repeat(2)), mech(15000), sop(), createTrendState());
        assert.equal(r.mse_ratio, 1);
        assert.equal(r.mse_status, 'normal');
    });

    it('MSE ratio compares with the best MSE on this bit run and flags a rise', () => {
        const state = createTrendState();
        evaluateDrillingTrends(makeWindow('drilling', repeat(2)), mech(20000), sop(), state);
        const r = evaluateDrillingTrends(makeWindow('drilling', repeat(2)), mech(32000), sop(), state);
        assert.equal(r.mse_ratio, 1.6);
        assert.equal(r.mse_status, 'mse_rising');
    });

    it('a trip starts a new bit run', () => {
        const state = createTrendState();
        evaluateDrillingTrends(makeWindow('drilling', repeat(2)), mech(20000), sop(), state);
        evaluateDrillingTrends(makeWindow('trip_out', repeat(2)), mech(null), sop(), state);
        assert.equal(evaluateDrillingTrends(makeWindow('drilling', repeat(2)), mech(32000), sop(), state).mse_ratio, 1);
    });

    it('no MSE means no ratio', () => {
        const r = evaluateDrillingTrends(makeWindow('drilling'), mech(null), sop(), createTrendState());
        assert.equal(r.mse_ratio, null);
        assert.equal(r.mse_status, 'no_data');
    });

    it('stick-slip index from surface rpm: (160 − 80) / (2 × 120) = 0.33', () => {
        const r = evaluateDrillingTrends(makeWindow('drilling', [{ rpm: 80 }, { rpm: 120 }, { rpm: 160 }]), mech(null), sop());
        assert.equal(r.stick_slip_index, 0.33);
        assert.equal(r.vibration_status, 'smooth');
    });

    it('trip speed is the fastest move between samples; swab only when tripping out', () => {
        // 25 ft in 10 s = 150 ft/min > 90
        const pts = [{ bit_depth_ft: 9000 }, { bit_depth_ft: 8975 }, { bit_depth_ft: 8970 }];
        const out = evaluateDrillingTrends(makeWindow('trip_out', pts), mech(null), sop());
        assert.equal(out.trip_speed_fpm, 150);
        assert.equal(out.swab_surge_status, 'swab_risk');
        assert.equal(evaluateDrillingTrends(makeWindow('trip_in', pts), mech(null), sop()).swab_surge_status, 'surge_risk');
    });

    it('a fast block move while drilling or circulating is not surge (old substring bug)', () => {
        const pts = [{ bit_depth_ft: 9000 }, { bit_depth_ft: 9025 }];
        assert.equal(evaluateDrillingTrends(makeWindow('drilling', pts), mech(null), sop()).swab_surge_status, 'normal');
        assert.equal(evaluateDrillingTrends(makeWindow('circulating', pts), mech(null), sop()).swab_surge_status, 'normal');
    });

    it('trip speed limit comes from the SOP profile', () => {
        const pts = [{ bit_depth_ft: 9000 }, { bit_depth_ft: 8990 }]; // 60 ft/min
        assert.equal(evaluateDrillingTrends(makeWindow('trip_out', pts), mech(null), sop()).swab_surge_status, 'normal');
        assert.equal(
            evaluateDrillingTrends(makeWindow('trip_out', pts), mech(null), sop({ max_trip_speed_fpm: 50 })).swab_surge_status,
            'swab_risk'
        );
    });
});
