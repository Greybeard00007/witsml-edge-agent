'use strict';

/**
 * Every tunable number in one place. Per-rig values live in the SOP profile
 * (see DEFAULT_SOP below) and can be changed at runtime through POST /api/sops.
 * Process-level settings come from environment variables.
 */

const path = require('node:path');

/** Operations the agent understands. Anything else is rejected at ingestion. */
const OPERATIONS = Object.freeze(['drilling', 'connection', 'circulating', 'trip_in', 'trip_out', 'reaming', 'other']);

/**
 * Default SOP profile. Units are oilfield units throughout:
 * klbs, rpm, gpm, s, USD/day, in, ft/min, bbl, gas units, psi, ppg.
 */
const DEFAULT_SOP = Object.freeze({
    // ILT rules
    min_wob: 5,
    min_rpm: 20,
    min_flow: 100,
    max_conn_time: 180,
    rig_day_rate_usd: 72000,
    // Drilling mechanics
    bit_size_in: 8.5,
    bit_friction_coeff: 0.35,
    mse_rise_ratio: 1.5,
    // Tripping
    max_trip_speed_fpm: 90,
    // Well control surveillance
    kick_flow_delta_gpm: 25,
    pit_alarm_bbl: 5,
    gas_alarm_units: 500,
    washout_spp_drop_pct: 15,
    packoff_spp_rise_pct: 15,
    max_ecd_ppg: null,
});

function intFromEnv(name, fallback) {
    const n = Number.parseInt(process.env[name] ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

function loadConfig(env = process.env) {
    const dataDir = path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'));
    return {
        port: intFromEnv('PORT', 3000),
        host: env.HOST || '0.0.0.0',
        trustProxy: env.TRUST_PROXY || false,
        dataDir,
        db: {
            host: env.DB_HOST || 'localhost',
            port: intFromEnv('DB_PORT', 5432),
            user: env.DB_USER || 'postgres',
            password: env.DB_PASSWORD,
            database: env.DB_NAME || 'witsml_telemetry',
        },
        ollama: {
            baseUrl: env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
            model: env.OLLAMA_MODEL_NAME || 'qwen2.5:1.5b',
            enabled: env.NARRATION_ENABLED !== 'false',
            timeoutMs: intFromEnv('NARRATION_TIMEOUT_MS', 30000),
            queueMax: intFromEnv('NARRATION_QUEUE_MAX', 50),
        },
        apiKey: env.EDGE_API_KEY || '',
        rateLimitPerMin: intFromEnv('EDGE_RATE_LIMIT_PER_MIN', 300),
        alertWebhookUrl: env.ALERT_WEBHOOK_URL || '',
        alertMinIltSeconds: intFromEnv('ALERT_MIN_ILT_SECONDS', 60),
        cloudSyncUrl: env.CLOUD_SYNC_URL || '',
        maxMetricRigs: intFromEnv('MAX_METRIC_RIGS', 100),
    };
}

/** Largest window the agent accepts, in seconds, and most samples per window. */
const MAX_WINDOW_SECONDS = 3600;
const MAX_SAMPLES_PER_WINDOW = 3600;

module.exports = {
    OPERATIONS,
    DEFAULT_SOP,
    MAX_WINDOW_SECONDS,
    MAX_SAMPLES_PER_WINDOW,
    loadConfig,
};
