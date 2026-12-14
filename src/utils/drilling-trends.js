'use strict';

/**
 * Trends that need memory across windows, per rig:
 *
 * - MSE ratio: current MSE divided by the lowest MSE seen on this bit run. A rising ratio
 *   at similar parameters suggests dulling or dysfunction. It is a trend indicator, not a
 *   wear percentage and not an IADC dull grade. A trip (trip_in / trip_out) starts a new bit run.
 * - Stick-slip index from SURFACE rpm / torque: (max − min) / (2 · mean). A surface proxy only;
 *   true stick-slip is measured downhole.
 * - Trip speed: the fastest bit movement between consecutive samples, ft/min. Swab / surge
 *   flags are raised only for trip_out / trip_in against the rig's max_trip_speed_fpm.
 */

const MIN_VALID_MSE_PSI = 1000;

function createTrendState() {
    return new Map();
}

function oscillationIndex(values) {
    const v = values.filter((x) => x > 0);
    if (v.length < 2) return 0;
    const avg = v.reduce((a, b) => a + b, 0) / v.length;
    if (avg <= 0) return 0;
    return (Math.max(...v) - Math.min(...v)) / (2 * avg);
}

function maxTripSpeedFpm(points) {
    let fastest = 0;
    for (let i = 1; i < points.length; i++) {
        const minutes = (Date.parse(points[i].timestamp) - Date.parse(points[i - 1].timestamp)) / 60000;
        if (minutes <= 0) continue;
        const speed = Math.abs(Number(points[i].bit_depth_ft) - Number(points[i - 1].bit_depth_ft)) / minutes;
        fastest = Math.max(fastest, speed);
    }
    return fastest;
}

function evaluateDrillingTrends(data, mechanics, sop, state = createTrendState()) {
    const points = data.telemetry;
    const op = data.metadata.active_operation;
    const rigId = data.metadata.rig_id;

    // Stick-slip (surface proxy)
    const ssi = Math.max(
        oscillationIndex(points.map((p) => Number(p.rpm))),
        oscillationIndex(points.map((p) => Number(p.torque_klbft ?? 0)))
    );
    const vibrationStatus = ssi >= 0.8 ? 'severe_stick_slip' : ssi >= 0.45 ? 'moderate_stick_slip' : 'smooth';

    // MSE ratio against best seen on this bit run
    if (op === 'trip_in' || op === 'trip_out') state.delete(rigId);
    let mseRatio = null;
    let mseStatus = 'no_data';
    if (mechanics.mse_psi !== null && mechanics.mse_psi >= MIN_VALID_MSE_PSI) {
        const best = Math.min(state.get(rigId) ?? Infinity, mechanics.mse_psi);
        state.set(rigId, best);
        mseRatio = Number((mechanics.mse_psi / best).toFixed(2));
        mseStatus = mseRatio >= sop.mse_rise_ratio ? 'mse_rising' : 'normal';
    }

    // Trip speed and swab / surge
    const tripSpeed = maxTripSpeedFpm(points);
    let swabSurge = 'normal';
    if (tripSpeed > sop.max_trip_speed_fpm) {
        if (op === 'trip_out') swabSurge = 'swab_risk';
        else if (op === 'trip_in') swabSurge = 'surge_risk';
    }

    return {
        stick_slip_index: Number(ssi.toFixed(2)),
        vibration_status: vibrationStatus,
        mse_ratio: mseRatio,
        mse_status: mseStatus,
        trip_speed_fpm: Number(tripSpeed.toFixed(1)),
        swab_surge_status: swabSurge,
    };
}

module.exports = { evaluateDrillingTrends, createTrendState, maxTripSpeedFpm };
