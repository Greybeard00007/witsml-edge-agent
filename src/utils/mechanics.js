'use strict';

/**
 * Drilling mechanics: measured ROP, Teale (1965) mechanical specific energy, ILT cost.
 *
 * ROP is only reported when it can be measured (hole depth increased across the window).
 * There is no empirical fallback: an unmeasured ROP is null, and so is MSE.
 */

function mean(points, key) {
    return points.reduce((sum, p) => sum + Number(p[key] ?? 0), 0) / points.length;
}

/** ft/hr from hole depth progression, or null when depth didn't advance. */
function measuredRop(points) {
    if (points.length < 2) return null;
    const first = points[0];
    const last = points[points.length - 1];
    const deltaFt = Number(last.hole_depth_ft) - Number(first.hole_depth_ft);
    const hours = (Date.parse(last.timestamp) - Date.parse(first.timestamp)) / 3600000;
    if (!(deltaFt > 0) || !(hours > 0)) return null;
    return deltaFt / hours;
}

/**
 * Teale MSE, psi:  MSE = WOB/A + 120·π·N·T / (A·ROP)
 *   WOB lbf, A bit area in², N rpm, T torque ft·lbf, ROP ft/hr.
 * Torque: measured surface torque when the window has it (an upper bound on bit torque,
 * since it includes string friction); otherwise the Pessier–Fear estimate
 *   T = μ · D · WOB / 36  (ft·lbf, D in inches).
 */
function tealeMse({ wobKlbs, rpm, ropFph, torqueKlbft, bitSizeIn, frictionCoeff }) {
    if (!(ropFph > 0) || !(wobKlbs > 0) || !(rpm > 0)) return { mse_psi: null, torque_source: null };
    const area = Math.PI * (bitSizeIn / 2) ** 2;
    const wobLbf = wobKlbs * 1000;
    const measured = torqueKlbft > 0;
    const torqueFtLbf = measured ? torqueKlbft * 1000 : (frictionCoeff * bitSizeIn * wobLbf) / 36;
    const mse = wobLbf / area + (120 * Math.PI * rpm * torqueFtLbf) / (area * ropFph);
    return { mse_psi: Math.round(mse), torque_source: measured ? 'measured_surface' : 'estimated_pessier_fear' };
}

function computeDrillingMechanics(data, sop, iltSeconds = 0) {
    const points = data.telemetry;
    const rop = measuredRop(points);
    const hasTorque = points.some((p) => p.torque_klbft !== undefined);
    const { mse_psi, torque_source } = tealeMse({
        wobKlbs: mean(points, 'wob_klbs'),
        rpm: mean(points, 'rpm'),
        ropFph: rop,
        torqueKlbft: hasTorque ? mean(points, 'torque_klbft') : 0,
        bitSizeIn: sop.bit_size_in,
        frictionCoeff: sop.bit_friction_coeff,
    });
    const costPerSecond = sop.rig_day_rate_usd / 86400;
    return {
        rop_fphr: rop === null ? null : Number(rop.toFixed(2)),
        mse_psi,
        torque_source,
        ilt_cost_usd: Number((Math.max(0, iltSeconds) * costPerSecond).toFixed(2)),
    };
}

module.exports = { computeDrillingMechanics, measuredRop, tealeMse };
