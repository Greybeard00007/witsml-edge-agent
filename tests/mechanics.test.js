'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { computeDrillingMechanics, tealeMse, measuredRop } = require('../src/utils/mechanics');
const { makeWindow, sop } = require('./helpers');

describe('Drilling mechanics', () => {
    it('ROP is null for a single sample (no invented power-law fallback)', () => {
        const m = computeDrillingMechanics(makeWindow('drilling', [{}]), sop());
        assert.equal(m.rop_fphr, null);
        assert.equal(m.mse_psi, null);
    });

    it('ROP is measured from depth progression: 10 ft in 6 min = 100 ft/hr', () => {
        // 37 samples 10 s apart → first to last 360 s = 0.1 h; 10 ft / 0.1 h = 100 ft/hr
        const points = Array.from({ length: 37 }, (_, i) => ({ hole_depth_ft: 10000 + (10 * i) / 36 }));
        assert.equal(computeDrillingMechanics(makeWindow('drilling', points), sop()).rop_fphr, 100);
    });

    it('ROP is null when depth does not advance', () => {
        assert.equal(measuredRop(makeWindow('drilling', [{}, {}]).telemetry), null);
    });

    it('Teale MSE by hand, estimated torque', () => {
        // WOB 18 klbs, 120 rpm, ROP 60 ft/hr, 8.5" bit, μ 0.35
        // A = π·4.25² = 56.745 in²; T = 0.35·8.5·18000/36 = 1487.5 ft·lbf
        // MSE = 18000/56.745 + 120π·120·1487.5/(56.745·60) = 317.2 + 19,764.7 = 20,082 psi
        const r = tealeMse({ wobKlbs: 18, rpm: 120, ropFph: 60, torqueKlbft: 0, bitSizeIn: 8.5, frictionCoeff: 0.35 });
        assert.equal(r.mse_psi, 20082);
        assert.equal(r.torque_source, 'estimated_pessier_fear');
    });

    it('Teale MSE uses measured torque when available', () => {
        // T = 10 klbf·ft = 10,000 ft·lbf → 317.2 + 120π·120·10000/(56.745·60) = 317.2 + 132,872.0 = 133,189 psi
        const r = tealeMse({ wobKlbs: 18, rpm: 120, ropFph: 60, torqueKlbft: 10, bitSizeIn: 8.5, frictionCoeff: 0.35 });
        assert.equal(r.mse_psi, 133189);
        assert.equal(r.torque_source, 'measured_surface');
    });

    it('bit size comes from the SOP profile', () => {
        const a = tealeMse({ wobKlbs: 18, rpm: 120, ropFph: 60, torqueKlbft: 0, bitSizeIn: 12.25, frictionCoeff: 0.35 });
        assert.notEqual(a.mse_psi, 20082);
    });

    it('ILT cost = seconds × day rate / 86,400', () => {
        // 180 s at $72,000/day = $150.00
        assert.equal(computeDrillingMechanics(makeWindow('drilling'), sop(), 180).ilt_cost_usd, 150);
    });
});
