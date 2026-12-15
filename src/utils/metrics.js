'use strict';

/**
 * Prometheus metrics. `createMetrics()` builds a fresh registry, so tests don't share state.
 *
 * Label cardinality: rig_id is validated at ingestion (pattern, 50 chars) and capped here:
 * after `maxRigs` distinct rigs, further rigs are reported under rig_id="other".
 * well_id and the operation are not used as labels.
 */

const client = require('prom-client');

function createMetrics({ maxRigs = 100 } = {}) {
    const register = new client.Registry();
    client.collectDefaultMetrics({ register, prefix: 'witsml_agent_' });
    const known = new Set();

    const rigLabel = (rigId) => {
        if (known.has(rigId)) return rigId;
        if (known.size < maxRigs) {
            known.add(rigId);
            return rigId;
        }
        return 'other';
    };

    const m = (Type, name, help, labelNames = [], extra = {}) => new Type({ name, help, labelNames, registers: [register], ...extra });

    return {
        register,
        rigLabel,
        batchesTotal: m(client.Counter, 'witsml_telemetry_batches_total', 'Telemetry windows received', ['rig_id', 'status']),
        pointsTotal: m(client.Counter, 'witsml_telemetry_points_total', 'Telemetry samples ingested', ['rig_id']),
        decisionsTotal: m(client.Counter, 'witsml_decisions_total', 'Rule decisions recorded', ['rig_id', 'actual_state', 'is_ilt']),
        iltDetections: m(client.Counter, 'witsml_ilt_detections_total', 'Windows outside SOP', ['rig_id', 'actual_state']),
        iltSeconds: m(client.Counter, 'witsml_ilt_duration_seconds_total', 'Seconds outside SOP', ['rig_id']),
        iltCost: m(client.Counter, 'witsml_ilt_cost_usd_total', 'Cost of time outside SOP, USD', ['rig_id']),
        wellControlEvents: m(client.Counter, 'witsml_well_control_events_total', 'Well control and hydraulic flags', [
            'rig_id',
            'event_type',
            'severity',
        ]),
        rop: m(client.Gauge, 'witsml_drilling_rop_fphr', 'Latest measured ROP, ft/hr', ['rig_id']),
        mse: m(client.Gauge, 'witsml_drilling_mse_psi', 'Latest Teale MSE, psi', ['rig_id']),
        mseRatio: m(client.Gauge, 'witsml_mse_ratio', 'Latest MSE divided by best MSE on this bit run', ['rig_id']),
        stickSlip: m(client.Gauge, 'witsml_stick_slip_index', 'Latest surface stick-slip index', ['rig_id']),
        tripSpeed: m(client.Gauge, 'witsml_trip_speed_fpm', 'Latest fastest bit movement between samples, ft/min', ['rig_id']),
        narrationDuration: m(client.Histogram, 'witsml_narration_duration_seconds', 'LLM narration latency', ['model', 'status'], {
            buckets: [0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60],
        }),
        narrationsTotal: m(client.Counter, 'witsml_narrations_total', 'Narration outcomes', ['status']),
        narrationTokens: m(client.Counter, 'witsml_narration_tokens_total', 'Tokens used by narration calls', ['kind']),
        narrationQueueDepth: m(client.Gauge, 'witsml_narration_queue_depth', 'Windows waiting for or in narration'),
        spoolPending: m(client.Gauge, 'witsml_edge_spool_pending', 'Records waiting in the edge spool'),
        alertsTotal: m(client.Counter, 'witsml_alert_events_total', 'Alerts raised', ['severity', 'status']),
    };
}

module.exports = { createMetrics };
