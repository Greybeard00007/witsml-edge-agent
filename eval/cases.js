'use strict';

/**
 * Labelled evaluation windows. Each label is the answer worked out by hand from the
 * SOP defaults (min WOB 5 klbs, min RPM 20, min flow 100 gpm, max connection 180 s,
 * kick/loss flow delta 25 gpm, pit alarm 5 bbl), not copied from the code's output.
 */

const T0 = Date.parse('2026-12-14T06:00:00Z');
const BASE = {
    hole_depth_ft: 10000,
    bit_depth_ft: 10000,
    block_pos_ft: 60,
    hook_load_klbs: 240,
    wob_klbs: 18,
    spp_psi: 2850,
    flow_in_gpm: 400,
    rpm: 125,
};

function win(op, n, point = () => ({}), { interval = 10, rig = 'Eval-Rig' } = {}) {
    const telemetry = Array.from({ length: n }, (_, i) => ({
        timestamp: new Date(T0 + i * interval * 1000).toISOString(),
        ...BASE,
        ...point(i),
    }));
    return {
        metadata: {
            well_id: 'Eval-Well',
            rig_id: rig,
            window_start: new Date(T0).toISOString(),
            window_end: new Date(T0 + n * interval * 1000).toISOString(),
            interval_seconds: interval,
            active_operation: op,
        },
        telemetry,
    };
}

const drilling = (i) => ({ hole_depth_ft: 10000 + i * 0.25, bit_depth_ft: 10000 + i * 0.25 }); // 90 ft/hr at 10 s
const pumpsOff = () => ({ wob_klbs: 0, rpm: 0, flow_in_gpm: 0, spp_psi: 0 });

/** [id, window, expected] — expected: is_ilt, ilt_seconds, well_control_status */
const CASES = [
    ['drill-in-sop', win('drilling', 18, drilling), { is_ilt: false, ilt_seconds: 0, wc: 'normal' }],
    [
        'drill-in-sop-at-minimums',
        win('drilling', 6, (i) => ({ ...drilling(i), wob_klbs: 5, rpm: 20, flow_in_gpm: 100 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'normal' },
    ],
    ['drill-low-wob', win('drilling', 18, (i) => ({ ...drilling(i), wob_klbs: 3 })), { is_ilt: true, ilt_seconds: 180, wc: 'normal' }],
    ['drill-low-rpm', win('drilling', 30, (i) => ({ ...drilling(i), rpm: 12 })), { is_ilt: true, ilt_seconds: 300, wc: 'normal' }],
    ['drill-low-flow', win('drilling', 12, (i) => ({ ...drilling(i), flow_in_gpm: 80 })), { is_ilt: true, ilt_seconds: 120, wc: 'normal' }],
    [
        'drill-all-low',
        win('drilling', 60, (i) => ({ ...drilling(i), wob_klbs: 2, rpm: 10, flow_in_gpm: 50 })),
        { is_ilt: true, ilt_seconds: 600, wc: 'normal' },
    ],
    [
        'drill-just-below-wob',
        win('drilling', 6, (i) => ({ ...drilling(i), wob_klbs: 4.9 })),
        { is_ilt: true, ilt_seconds: 60, wc: 'normal' },
    ],
    [
        'drill-long-window-low',
        win('drilling', 360, (i) => ({ ...drilling(i), wob_klbs: 3 })),
        { is_ilt: true, ilt_seconds: 3600, wc: 'normal' },
    ],
    ['conn-short', win('connection', 9, pumpsOff), { is_ilt: false, ilt_seconds: 0, wc: 'normal' }],
    ['conn-at-limit', win('connection', 18, pumpsOff), { is_ilt: false, ilt_seconds: 0, wc: 'normal' }],
    ['conn-slow-70s', win('connection', 25, pumpsOff), { is_ilt: true, ilt_seconds: 70, wc: 'normal' }],
    ['conn-slow-420s', win('connection', 60, pumpsOff), { is_ilt: true, ilt_seconds: 420, wc: 'normal' }],
    ['circ-ok', win('circulating', 12, () => ({ wob_klbs: 0, rpm: 60 })), { is_ilt: false, ilt_seconds: 0, wc: 'normal' }],
    [
        'circ-low-flow',
        win('circulating', 12, () => ({ wob_klbs: 0, rpm: 0, flow_in_gpm: 70 })),
        { is_ilt: true, ilt_seconds: 120, wc: 'normal' },
    ],
    [
        'trip-out-normal',
        win('trip_out', 6, (i) => ({ wob_klbs: 0, rpm: 0, flow_in_gpm: 0, bit_depth_ft: 9000 - i * 10 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'normal' },
    ],
    [
        'kick-flow-delta',
        win('drilling', 12, (i) => ({ ...drilling(i), flow_out_gpm: 435 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'kick_warning' },
    ],
    [
        'kick-pit-gain',
        win('drilling', 12, (i) => ({ ...drilling(i), flow_out_gpm: 400, pit_volume_bbl: 620 + i * 0.6 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'kick_warning' },
    ],
    [
        'kick-pumps-off-flow',
        win('connection', 9, () => ({ ...pumpsOff(), flow_out_gpm: 25 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'kick_warning' },
    ],
    [
        'kick-while-below-sop',
        win('drilling', 12, (i) => ({ ...drilling(i), wob_klbs: 3, flow_out_gpm: 440 })),
        { is_ilt: true, ilt_seconds: 120, wc: 'kick_warning' },
    ],
    [
        'pit-volume-steady',
        win('drilling', 12, (i) => ({ ...drilling(i), flow_out_gpm: 401, pit_volume_bbl: 620.4 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'normal' },
    ],
    [
        'loss-flow',
        win('drilling', 12, (i) => ({ ...drilling(i), flow_out_gpm: 360 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'lost_circulation' },
    ],
    [
        'loss-pit',
        win('circulating', 12, (i) => ({ wob_klbs: 0, rpm: 0, pit_volume_bbl: 620 - i * 0.7 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'lost_circulation' },
    ],
    [
        'small-gain-under-alarm',
        win('drilling', 12, (i) => ({ ...drilling(i), pit_volume_bbl: 620 + i * 0.3 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'normal' },
    ],
    [
        'conn-slow-and-flowing',
        win('connection', 25, () => ({ ...pumpsOff(), flow_out_gpm: 30 })),
        { is_ilt: true, ilt_seconds: 70, wc: 'kick_warning' },
    ],
];

/**
 * Held-out cases, written after the narrative checks were tuned on CASES and never used
 * to tune them. Report these separately: they are the honest estimate.
 */
const fast = (i) => ({ hole_depth_ft: 12000 + i * 0.5, bit_depth_ft: 12000 + i * 0.5 }); // 360 ft/hr at 5 s
const HOLDOUT = [
    ['h-drill-ok-5s', win('drilling', 24, fast, { interval: 5 }), { is_ilt: false, ilt_seconds: 0, wc: 'normal' }],
    [
        'h-drill-flow-95',
        win('drilling', 20, (i) => ({ ...fast(i), flow_in_gpm: 95 }), { interval: 5 }),
        { is_ilt: true, ilt_seconds: 100, wc: 'normal' },
    ],
    ['h-drill-rpm-19.5', win('drilling', 8, (i) => ({ ...drilling(i), rpm: 19.5 })), { is_ilt: true, ilt_seconds: 80, wc: 'normal' }],
    ['h-conn-150s', win('connection', 30, pumpsOff, { interval: 5 }), { is_ilt: false, ilt_seconds: 0, wc: 'normal' }],
    ['h-conn-200s', win('connection', 40, pumpsOff, { interval: 5 }), { is_ilt: true, ilt_seconds: 20, wc: 'normal' }],
    [
        'h-circ-flow-99',
        win('circulating', 6, () => ({ wob_klbs: 0, rpm: 30, flow_in_gpm: 99 })),
        { is_ilt: true, ilt_seconds: 60, wc: 'normal' },
    ],
    [
        'h-kick-gain-5.5',
        win('drilling', 12, (i) => ({ ...drilling(i), pit_volume_bbl: 700 + i * 0.5 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'kick_warning' },
    ],
    [
        'h-loss-30gpm',
        win('circulating', 6, () => ({ wob_klbs: 0, rpm: 0, flow_out_gpm: 370 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'lost_circulation' },
    ],
    [
        'h-trip-in',
        win('trip_in', 6, (i) => ({ wob_klbs: 0, rpm: 0, flow_in_gpm: 0, bit_depth_ft: 5000 + i * 12 })),
        { is_ilt: false, ilt_seconds: 0, wc: 'normal' },
    ],
    ['h-reaming', win('reaming', 6, () => ({ wob_klbs: 4, rpm: 80 })), { is_ilt: false, ilt_seconds: 0, wc: 'normal' }],
    [
        'h-drill-wob-low-kick',
        win('drilling', 6, (i) => ({ ...drilling(i), wob_klbs: 1, flow_out_gpm: 430 })),
        { is_ilt: true, ilt_seconds: 60, wc: 'kick_warning' },
    ],
    [
        'h-conn-slow-pit-loss',
        win('connection', 20, (i) => ({ ...pumpsOff(), pit_volume_bbl: 650 - i * 0.4 })),
        { is_ilt: true, ilt_seconds: 20, wc: 'lost_circulation' },
    ],
];

module.exports = { CASES, HOLDOUT };
