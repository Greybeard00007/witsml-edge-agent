'use strict';

/**
 * Process entry point: builds the real dependencies, runs migrations (retrying until the
 * database is reachable), loads per-rig SOP profiles, and starts the HTTP server.
 */

require('dotenv').config({ quiet: true });
const path = require('node:path');
const EventEmitter = require('node:events');
const { Pool } = require('pg');
const { loadConfig } = require('./config');
const { createApp } = require('./app');
const { createDb } = require('./services/db');
const { createSopStore } = require('./services/sop-store');
const { createPipeline } = require('./services/pipeline');
const { createNarrator } = require('./services/narrator');
const { createOllamaGenerator, checkOllamaHealth } = require('./services/ollama');
const { createSpooler } = require('./utils/spooler');
const { createCloudSync } = require('./utils/cloud-sync');
const { createAlerter } = require('./utils/alerter');
const { createAuditLog } = require('./utils/audit-log');
const { createMetrics } = require('./utils/metrics');

const STARTUP_RETRY_MS = 30000;

function buildRuntime(config) {
    if (!config.db.password) {
        throw new Error('DB_PASSWORD is not set. Copy .env.example to .env and set it.');
    }
    const pool = new Pool({ ...config.db, allowExitOnIdle: true });
    pool.on('error', (err) => console.error('[db] idle client error:', err.message));
    const db = createDb(pool);
    const metrics = createMetrics({ maxRigs: config.maxMetricRigs });
    const events = new EventEmitter();
    events.setMaxListeners(200);
    const logsDir = path.join(config.dataDir, 'logs');
    const spooler = createSpooler({ dir: logsDir, metrics });
    const sopStore = createSopStore({ dataDir: config.dataDir, db });
    const alerter = createAlerter({ webhookUrl: config.alertWebhookUrl, minIltSeconds: config.alertMinIltSeconds, metrics });
    const cloudSync = createCloudSync({ db, url: config.cloudSyncUrl, apiKey: config.apiKey, dataDir: config.dataDir });
    const auditLog = createAuditLog({ dir: logsDir });
    const pipeline = createPipeline({ db, sopStore, alerter, spooler, auditLog, metrics, events });

    if (config.ollama.enabled) {
        pipeline.setNarrator(
            createNarrator({
                generate: createOllamaGenerator(config.ollama),
                model: config.ollama.model,
                timeoutMs: config.ollama.timeoutMs,
                queueMax: config.ollama.queueMax,
                onResult: pipeline.onNarration,
                metrics,
            })
        );
    }

    const checkOllama = config.ollama.enabled
        ? () => checkOllamaHealth(config.ollama)
        : async () => ({ ok: false, model: null, error: 'narration disabled' });

    const app = createApp({ config, db, sopStore, pipeline, alerter, spooler, cloudSync, metrics, events, checkOllama });
    return { app, db, sopStore, pipeline };
}

/** Runs migrations and loads rig SOPs; retries in the background until it succeeds. */
function prepareDatabase({ db, sopStore, pipeline }) {
    const attempt = async () => {
        try {
            const ran = await db.migrate();
            if (ran.length) console.log(`[db] applied migrations: ${ran.join(', ')}`);
            const rigs = await sopStore.loadFromDb();
            console.log(`[sop] loaded ${rigs} per-rig profile(s) from the database`);
            await pipeline.replaySpool();
        } catch (err) {
            console.warn(`[db] not ready (${err.message}); retrying in ${STARTUP_RETRY_MS / 1000} s`);
            setTimeout(attempt, STARTUP_RETRY_MS).unref();
        }
    };
    return attempt();
}

if (require.main === module) {
    const config = loadConfig();
    const runtime = buildRuntime(config);
    if (!config.apiKey) {
        console.warn('[auth] EDGE_API_KEY is not set: write endpoints are open. Set it for anything beyond a local demo.');
    }
    prepareDatabase(runtime);
    const server = runtime.app.listen(config.port, config.host, () => {
        console.log(`WITSML Edge Agent listening on ${config.host}:${config.port}`);
    });
    const shutdown = (signal) => {
        console.log(`[agent] ${signal} received, shutting down`);
        server.close(() => {
            runtime.db
                .end()
                .catch(() => {})
                .finally(() => process.exit(0));
        });
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = { buildRuntime, prepareDatabase };
