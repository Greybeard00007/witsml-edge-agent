'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateWellControl, createWellControlState } = require('../src/utils/wellcontrol');
const { makeWindow, repeat, sop } = require('./helpers');

const ramp = (from, to, n, key) => Array.from({ length: n }, (_, i) => ({ [key]: from + ((to - from) * i) / (n - 1) }));

describe('Well control flags', () => {
    it('normal returns raise nothing', () => {
        const r = evaluateWellControl(makeWindow('drilling', repeat(5, { flow_out_gpm: 400, pit_volume_bbl: 620 })), sop());
        assert.equal(r.well_control_status, 'normal');
    });

    it('pit volume (TVCA) of ~620 bbl is volume, not gain: no false kick', () => {
        const r = evaluateWellControl(makeWindow('drilling', repeat(5, { pit_volume_bbl: 620.5 })), sop());
        assert.equal(r.well_control_status, 'normal');
        assert.equal(r.pit_gain_bbl, 0);
    });

    it('a pit volume rise of 6 bbl across the window is a kick warning', () => {
        const r = evaluateWellControl(makeWindow('drilling', ramp(620, 626, 7, 'pit_volume_bbl')), sop());
        assert.equal(r.well_control_status, 'kick_warning');
        assert.equal(r.pit_gain_bbl, 6);
    });

    it('a 0→9 bbl pit gain ramp alarms (old code averaged it to 4.5 and stayed normal)', () => {
        const r = evaluateWellControl(makeWindow('drilling', ramp(0, 9, 10, 'pit_gain_bbl')), sop());
        assert.equal(r.well_control_status, 'kick_warning');
        assert.equal(r.pit_gain_bbl, 9);
    });

    it('flow out exceeding flow in by the SOP delta is a kick warning', () => {
        const r = evaluateWellControl(makeWindow('drilling', repeat(3, { flow_out_gpm: 430 })), sop());
        assert.equal(r.well_control_status, 'kick_warning');
        assert.equal(r.differential_flow_gpm, 30);
    });

    it('flow with pumps off is a kick warning', () => {
        const r = evaluateWellControl(makeWindow('connection', repeat(3, { flow_in_gpm: 0, flow_out_gpm: 20 })), sop());
        assert.equal(r.well_control_status, 'kick_warning');
    });

    it('losses are flagged from flow and from pit volume', () => {
        assert.equal(
            evaluateWellControl(makeWindow('drilling', repeat(3, { flow_out_gpm: 360 })), sop()).well_control_status,
            'lost_circulation'
        );
        assert.equal(
            evaluateWellControl(makeWindow('drilling', ramp(620, 612, 5, 'pit_volume_bbl')), sop()).well_control_status,
            'lost_circulation'
        );
    });

    it('thresholds come from the SOP profile', () => {
        const w = makeWindow('drilling', ramp(620, 623, 4, 'pit_volume_bbl'));
        assert.equal(evaluateWellControl(w, sop()).well_control_status, 'normal');
        assert.equal(evaluateWellControl(w, sop({ pit_alarm_bbl: 2 })).well_control_status, 'kick_warning');
    });

    it('SPP trend at similar flow: a 20 % drop is washout risk, a 20 % rise is packoff risk', () => {
        const state = createWellControlState();
        evaluateWellControl(makeWindow('drilling', repeat(3, { spp_psi: 3000 })), sop(), state);
        const drop = evaluateWellControl(makeWindow('drilling', repeat(3, { spp_psi: 2400 })), sop(), state);
        assert.equal(drop.well_control_status, 'washout_risk');
        const state2 = createWellControlState();
        evaluateWellControl(makeWindow('drilling', repeat(3, { spp_psi: 3000 })), sop(), state2);
        assert.equal(
            evaluateWellControl(makeWindow('drilling', repeat(3, { spp_psi: 3600 })), sop(), state2).well_control_status,
            'packoff_risk'
        );
    });

    it('SPP change with a different flow rate is not a trend flag', () => {
        const state = createWellControlState();
        evaluateWellControl(makeWindow('drilling', repeat(3, { spp_psi: 3000, flow_in_gpm: 400 })), sop(), state);
        const r = evaluateWellControl(makeWindow('drilling', repeat(3, { spp_psi: 2000, flow_in_gpm: 300 })), sop(), state);
        assert.equal(r.well_control_status, 'normal');
    });

    it('ECD is only checked against a configured limit', () => {
        const w = makeWindow('drilling', repeat(3, { ecd_ppg: 16.8 }));
        assert.equal(evaluateWellControl(w, sop()).well_control_status, 'normal');
        assert.equal(evaluateWellControl(w, sop({ max_ecd_ppg: 16.5 })).well_control_status, 'ecd_limit');
    });
});
