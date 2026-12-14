'use strict';

/**
 * Unit conversion into the agent's canonical oilfield units.
 * Unit strings follow the WITSML 1.4.1.1 unit dictionary where one exists
 * (e.g. "galUS/min", "kft.lbf", "lbm/galUS"); common aliases are accepted too.
 * An unknown unit is an error, never a silent pass-through.
 */

const CONVERSIONS = Object.freeze({
    ft: { ft: 1, m: 3.280839895, in: 1 / 12 },
    klbs: { klbf: 1, kip: 1, '1000 lbf': 1, klbs: 1, lbf: 0.001, kN: 0.2248089431, kgf: 0.00220462262, tonf_metric: 2.20462262 },
    psi: { psi: 1, kPa: 0.1450377377, bar: 14.503773773, MPa: 145.03773773, Pa: 0.0001450377377 },
    gpm: {
        'galUS/min': 1,
        gpm: 1,
        'gal/min': 1,
        'm3/min': 264.1720524,
        'L/min': 0.2641720524,
        'm3/h': 4.402867541,
        'm3/s': 15850.32314,
        'bbl/min': 42,
    },
    bbl: { bbl: 1, m3: 6.28981077, L: 0.00628981077, galUS: 1 / 42 },
    ppg: { 'lbm/galUS': 1, ppg: 1, 'g/cm3': 8.345404452, sg: 8.345404452, 'kg/m3': 0.008345404452 },
    klbft: {
        'kft.lbf': 1,
        'klbf.ft': 1,
        'kft·lbf': 1,
        klbft: 1,
        'ft.lbf': 0.001,
        'kN.m': 0.7375621493,
        'N.m': 0.0007375621493,
    },
    rpm: { rpm: 1, 'c/min': 1, '1/min': 1, 'rev/min': 1 },
    // Gas readings are in instrument-specific "units"; no conversion is meaningful.
    gas: { unit: 1, units: 1, '%': 1, ppm: 1, Euc: 1, '': 1 },
});

/** Canonical unit family of each canonical field. */
const FIELD_FAMILY = Object.freeze({
    hole_depth_ft: 'ft',
    bit_depth_ft: 'ft',
    block_pos_ft: 'ft',
    hook_load_klbs: 'klbs',
    wob_klbs: 'klbs',
    spp_psi: 'psi',
    flow_in_gpm: 'gpm',
    flow_out_gpm: 'gpm',
    pit_volume_bbl: 'bbl',
    pit_gain_bbl: 'bbl',
    ecd_ppg: 'ppg',
    torque_klbft: 'klbft',
    rpm: 'rpm',
    gas_units: 'gas',
});

/**
 * Returns a function converting a value in `unit` into the field's canonical unit,
 * or throws if the unit is unknown for that field.
 */
function converterFor(field, unit) {
    const family = FIELD_FAMILY[field];
    if (!family) throw new Error(`No unit family for field ${field}`);
    const table = CONVERSIONS[family];
    const key = String(unit ?? '').trim();
    const factor = table[key] ?? table[key.toLowerCase()];
    if (factor === undefined) {
        throw new Error(`Unsupported unit "${key}" for ${field} (expected one of: ${Object.keys(table).filter(Boolean).join(', ')})`);
    }
    return (value) => value * factor;
}

module.exports = { converterFor, FIELD_FAMILY, CONVERSIONS };
