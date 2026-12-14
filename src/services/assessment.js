'use strict';

/**
 * Builds the complete, deterministic assessment of one telemetry window.
 * This is the record that gets stored, alerted on and streamed. The language model
 * (if enabled) only adds a narrative to it later, and can never change it.
 */

const { evaluateSopRules } = require('./rules');
const { computeDrillingMechanics } = require('../utils/mechanics');
const { evaluateWellControl } = require('../utils/wellcontrol');
const { evaluateDrillingTrends } = require('../utils/drilling-trends');

/** Most severe status wins: well control, then swab/surge, then MSE trend. */
function overallStatus(wellControl, trends) {
    if (wellControl.well_control_status !== 'normal') return wellControl.well_control_status;
    if (trends.swab_surge_status !== 'normal') return trends.swab_surge_status;
    if (trends.mse_status === 'mse_rising') return 'mse_rising';
    return 'normal';
}

function buildAssessment(data, sop, state) {
    const rules = evaluateSopRules(data, sop);
    const mechanics = computeDrillingMechanics(data, sop, rules.ilt_duration_seconds);
    const wellControl = evaluateWellControl(data, sop, state.wellControl);
    const trends = evaluateDrillingTrends(data, mechanics, sop, state.trends);

    return {
        rig_id: data.metadata.rig_id,
        well_id: data.metadata.well_id,
        declared_op: rules.declared_op,
        actual_state: rules.actual_state,
        is_ilt: rules.is_ilt,
        ilt_duration_seconds: rules.ilt_duration_seconds,
        ilt_cost_usd: mechanics.ilt_cost_usd,
        justification: rules.justification,
        checks: rules.checks,
        averages: rules.averages,
        rop_fphr: mechanics.rop_fphr,
        mse_psi: mechanics.mse_psi,
        torque_source: mechanics.torque_source,
        mse_ratio: trends.mse_ratio,
        stick_slip_index: trends.stick_slip_index,
        vibration_status: trends.vibration_status,
        trip_speed_fpm: trends.trip_speed_fpm,
        well_control_status: wellControl.well_control_status,
        hydraulic_status: overallStatus(wellControl, trends),
        well_control: wellControl,
        window_start: data.metadata.window_start,
        timestamp: data.metadata.window_end,
        narrative: null,
        narration_status: 'pending',
    };
}

module.exports = { buildAssessment, overallStatus };
