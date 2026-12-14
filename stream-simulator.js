'use strict';

/**
 * Sends synthetic telemetry windows to a running agent.
 *
 *   node stream-simulator.js               one pass of each scenario
 *   node stream-simulator.js --continuous  loop forever (SIM_INTERVAL_MS, default 15000)
 *
 * AGENT_URL defaults to http://localhost:3000. Set EDGE_API_KEY if the agent requires it.
 */

require('dotenv').config({ quiet: true });

const AGENT_URL = process.env.AGENT_URL || 'http://localhost:3000';
const INTERVAL_S = 10;

let holeDepth = 10000;

/** A window of n samples ending now. rop in ft/hr advances hole and bit depth. */
function makeWindow(op, n, { rop = 0, point = () => ({}), rigId = 'Rig-1', wellId = 'Well-1' } = {}) {
    const end = Date.now();
    const start = end - n * INTERVAL_S * 1000;
    const telemetry = Array.from({ length: n }, (_, i) => {
        const depth = holeDepth + (rop * i * INTERVAL_S) / 3600;
        return {
            timestamp: new Date(start + i * INTERVAL_S * 1000).toISOString(),
            hole_depth_ft: Number(depth.toFixed(2)),
            bit_depth_ft: Number(depth.toFixed(2)),
            block_pos_ft: 60,
            hook_load_klbs: 240,
            wob_klbs: 18,
            spp_psi: 2850,
            flow_in_gpm: 400,
            rpm: 125,
            flow_out_gpm: 400,
            pit_volume_bbl: 620,
            ...point(i),
        };
    });
    holeDepth = telemetry[telemetry.length - 1].hole_depth_ft;
    return {
        metadata: {
            well_id: wellId,
            rig_id: rigId,
            window_start: new Date(start).toISOString(),
            window_end: new Date(end).toISOString(),
            interval_seconds: INTERVAL_S,
            active_operation: op,
        },
        telemetry,
    };
}

const SCENARIOS = {
    drilling_in_sop: () => makeWindow('drilling', 18, { rop: 90 }),
    drilling_below_sop: () =>
        makeWindow('drilling', 18, { rop: 12, point: () => ({ wob_klbs: 3, rpm: 14, flow_in_gpm: 90, flow_out_gpm: 90 }) }),
    slow_connection: () =>
        makeWindow('connection', 25, { point: () => ({ wob_klbs: 0, rpm: 0, flow_in_gpm: 0, flow_out_gpm: 0, spp_psi: 0 }) }),
    kick_indicators: () =>
        makeWindow('drilling', 12, {
            rop: 90,
            point: (i) => ({ flow_out_gpm: 400 + 6 * i, pit_volume_bbl: 620 + 0.8 * i, gas_units: 300 + 40 * i }),
        }),
};

async function send(name) {
    const body = SCENARIOS[name]();
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.EDGE_API_KEY) headers['X-Edge-Key'] = process.env.EDGE_API_KEY;
    try {
        const res = await fetch(new URL('/api/v1/telemetry', AGENT_URL), { method: 'POST', headers, body: JSON.stringify(body) });
        const text = await res.text();
        console.log(`[sim] ${name}: HTTP ${res.status} ${text}`);
    } catch (err) {
        console.error(`[sim] ${name}: ${err.message}`);
    }
}

async function main() {
    const names = Object.keys(SCENARIOS);
    if (!process.argv.includes('--continuous')) {
        for (const name of names) await send(name);
        return;
    }
    const pause = Number(process.env.SIM_INTERVAL_MS) || 15000;
    const cycle = ['drilling_in_sop', 'drilling_in_sop', 'drilling_below_sop', 'slow_connection'];
    for (let i = 0; ; i++) {
        await send(cycle[i % cycle.length]);
        await new Promise((r) => setTimeout(r, pause));
    }
}

if (require.main === module) main();

module.exports = { makeWindow, SCENARIOS };
