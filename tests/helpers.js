'use strict';

/** Shared test fixtures: telemetry windows, an in-memory fake database, and an app builder. */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const { DEFAULT_SOP } = require('../src/config');
const { createApp } = require('../src/app');
const { createSopStore } = require('../src/services/sop-store');
const { createPipeline } = require('../src/services/pipeline');
const { createNarrator } = require('../src/services/narrator');
const { createSpooler } = require('../src/utils/spooler');
const { createCloudSync } = require('../src/utils/cloud-sync');
const { createAlerter } = require('../src/utils/alerter');
const { createMetrics } = require('../src/utils/metrics');

const T0 = Date.parse('2026-12-14T06:00:00Z');

const BASE_POINT = Object.freeze({
    hole_depth_ft: 10000,
    bit_depth_ft: 10000,
    block_pos_ft: 60,
    hook_load_klbs: 240,
    wob_klbs: 18,
    spp_psi: 2850,
    flow_in_gpm: 400,
    rpm: 125,
});

/**
 * Builds a valid window. `points` are overrides for each sample; samples are
 * `interval` seconds apart starting at T0. The window covers exactly the samples.
 */
function makeWindow(op, points = [{}], { interval = 10, rig = 'Rig-1', well = 'Well-1', start = T0 } = {}) {
    const telemetry = points.map((p, i) => ({
        timestamp: new Date(start + i * interval * 1000).toISOString(),
        ...BASE_POINT,
        ...p,
    }));
    return {
        metadata: {
            well_id: well,
            rig_id: rig,
            window_start: new Date(start).toISOString(),
            window_end: new Date(start + points.length * interval * 1000).toISOString(),
            interval_seconds: interval,
            active_operation: op,
        },
        telemetry,
    };
}

/** n samples of the same overrides. */
const repeat = (n, p = {}) => Array.from({ length: n }, () => ({ ...p }));

/** Fake database with the same interface as createDb(). `down` makes every call fail. */
function createFakeDb() {
    const state = { batches: [], decisions: [], sops: new Map(), down: false, nextId: 1, narrations: [] };
    const guard = () => {
        if (state.down) throw new Error('connect ECONNREFUSED');
    };
    return {
        state,
        async migrate() {
            guard();
            return [];
        },
        async insertBatch(b) {
            guard();
            state.batches.push(b);
        },
        async insertDecision(d) {
            guard();
            const id = state.nextId++;
            state.decisions.push({ ...d, id });
            return id;
        },
        async updateNarration(id, timestamp, n) {
            guard();
            state.narrations.push({ id, timestamp, ...n });
            const row = state.decisions.find((d) => d.id === id);
            if (row) Object.assign(row, { narrative: n.narrative, narration_status: n.status });
        },
        async upsertRigSop(rigId, sop) {
            guard();
            state.sops.set(rigId, { rig_id: rigId, ...sop, profile: sop });
        },
        async getAllRigSops() {
            guard();
            return [...state.sops.values()];
        },
        async getRecentDecisions() {
            guard();
            return [...state.decisions].reverse();
        },
        async getDecisionsAfterId(afterId, limit) {
            guard();
            return state.decisions.filter((d) => d.id > afterId).slice(0, limit);
        },
        async getRecentBatches() {
            guard();
            return state.batches.slice(-10).reverse();
        },
        async getHourlyIltSummary() {
            guard();
            return [];
        },
        async getStats() {
            guard();
            return { total_batches: state.batches.length, total_decisions: state.decisions.length };
        },
        async getFleetLeaderboard() {
            guard();
            return [];
        },
        async checkHealth() {
            return state.down ? { ok: false, error: 'down' } : { ok: true, latency_ms: 1 };
        },
        async end() {},
    };
}

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'witsml-test-'));
}

/**
 * Builds the full app on fakes. `generate` is the fake model; omit it to disable narration.
 */
function buildTestApp({
    generate,
    apiKey = '',
    rateLimitPerMin = 1000,
    queueMax = 10,
    timeoutMs = 500,
    cloudSyncUrl = '',
    fetchImpl,
} = {}) {
    const dataDir = tempDir();
    const db = createFakeDb();
    const metrics = createMetrics();
    const events = new EventEmitter();
    const spooler = createSpooler({ dir: path.join(dataDir, 'logs'), metrics });
    const sopStore = createSopStore({ dataDir, db });
    const alerter = createAlerter({ webhookUrl: '', minIltSeconds: 60, metrics });
    const cloudSync = createCloudSync({ db, url: cloudSyncUrl, dataDir, fetchImpl });
    const auditLog = {
        entries: [],
        write(e) {
            this.entries.push(e);
        },
    };
    const pipeline = createPipeline({ db, sopStore, alerter, spooler, auditLog, metrics, events, logger: { warn() {}, error() {} } });
    let narrator = null;
    if (generate) {
        narrator = createNarrator({ generate, model: 'fake-model', timeoutMs, queueMax, onResult: pipeline.onNarration, metrics });
        pipeline.setNarrator(narrator);
    }
    const config = { apiKey, rateLimitPerMin, trustProxy: false };
    const checkOllama = async () => ({ ok: Boolean(generate), model: 'fake-model' });
    const app = createApp({ config, db, sopStore, pipeline, alerter, spooler, cloudSync, metrics, events, checkOllama });
    return { app, db, sopStore, pipeline, narrator, spooler, metrics, events, alerter, auditLog, dataDir, cloudSync };
}

/** Starts the app on an ephemeral port; returns { url, close }. */
async function listen(app) {
    const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();
    return {
        url: `http://127.0.0.1:${port}`,
        close: () => {
            app.locals.rateLimiter?.stop?.();
            return new Promise((r) => server.close(r));
        },
    };
}

const sop = (overrides = {}) => ({ ...DEFAULT_SOP, ...overrides });

module.exports = { T0, makeWindow, repeat, createFakeDb, buildTestApp, listen, tempDir, sop };
