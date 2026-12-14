'use strict';

/**
 * Express app factory. Every dependency is passed in, so tests build the app with a fake
 * database and a fake model and never touch the network.
 */

const path = require('node:path');
const express = require('express');
const { sopUpdateSchema, idSchema, formatIssues } = require('./schemas');
const { createTelemetryRouter } = require('./routes/telemetry');
const { createApiKeyGuard } = require('./utils/auth');
const { createRateLimiter } = require('./utils/rate-limit');
const { getOpenApiSpec, renderApiDocsHtml } = require('./utils/openapi');

const CSV_COLUMNS = [
    'id',
    'timestamp',
    'rig_id',
    'well_id',
    'declared_op',
    'actual_state',
    'is_ilt',
    'ilt_duration_seconds',
    'ilt_cost_usd',
    'rop_fphr',
    'mse_psi',
    'mse_ratio',
    'hydraulic_status',
    'justification',
    'narrative',
    'narration_status',
];

function escapeCsvCell(value) {
    if (value === null || value === undefined) return '';
    let str = value instanceof Date ? value.toISOString() : String(value);
    // Neutralise spreadsheet formula injection.
    if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/** Wraps an async handler so a rejected DB call becomes a 503 instead of an empty list. */
const dbRoute = (handler) => async (req, res) => {
    try {
        await handler(req, res);
    } catch (err) {
        res.status(503).json({ status: 'error', message: 'Database unavailable', detail: err.message });
    }
};

function createApp(deps) {
    const { config, db, sopStore, pipeline, alerter, spooler, cloudSync, metrics, events, checkOllama } = deps;
    const app = express();
    app.disable('x-powered-by');
    if (config.trustProxy) app.set('trust proxy', config.trustProxy);

    const requireKey = createApiKeyGuard(config.apiKey);
    const rateLimiter = deps.rateLimiter || createRateLimiter({ maxPerMinute: config.rateLimitPerMin });
    app.locals.rateLimiter = rateLimiter;

    app.get('/health', (req, res) => res.json({ status: 'healthy', service: 'witsml-edge-agent' }));

    // Ready = can store decisions. Ollama being down doesn't make the agent unready:
    // the rules keep working and narration reports itself unavailable.
    app.get('/ready', async (req, res) => {
        const [timescaledb, ollama] = await Promise.all([db.checkHealth(), checkOllama()]);
        res.status(timescaledb.ok ? 200 : 503).json({
            status: timescaledb.ok ? (ollama.ok ? 'ready' : 'ready_without_narration') : 'not_ready',
            timescaledb,
            ollama,
            narration: pipeline.narratorStatus(),
            spool: spooler.status(),
            cloud_sync: cloudSync.status(),
            auth: config.apiKey ? 'api_key_required_for_writes' : 'open_demo_mode',
        });
    });

    app.get('/metrics', async (req, res) => {
        res.set('Content-Type', metrics.register.contentType);
        res.end(await metrics.register.metrics());
    });
    app.get('/openapi.json', (req, res) => res.json(getOpenApiSpec()));
    app.get('/api/docs', (req, res) => res.type('html').send(renderApiDocsHtml()));
    app.use(express.static(path.join(__dirname, '..', 'public')));

    // --- SOP profiles ---
    app.get('/api/sops', (req, res) => {
        const rig = req.query.rig_id;
        if (rig !== undefined && !idSchema.safeParse(rig).success)
            return res.status(400).json({ status: 'error', message: 'Invalid rig_id' });
        return res.json(sopStore.get(rig));
    });
    app.get('/api/sops/profiles', (req, res) => res.json(sopStore.all()));
    app.post('/api/sops', requireKey, express.json(), async (req, res) => {
        const body = { ...(req.body || {}) };
        if (req.query.rig_id !== undefined) body.rig_id = req.query.rig_id;
        const parsed = sopUpdateSchema.safeParse(body);
        if (!parsed.success)
            return res.status(400).json({ status: 'error', message: 'Invalid SOP update', issues: formatIssues(parsed.error) });
        const { rig_id: rigId, ...changes } = parsed.data;
        try {
            const updated = await sopStore.update(changes, rigId);
            return res.json({ status: 'updated', rig_id: rigId || 'default', config: updated });
        } catch (err) {
            return res.status(503).json({ status: 'error', message: 'Could not persist SOP profile', detail: err.message });
        }
    });

    // --- Queries ---
    app.get(
        '/api/decisions',
        dbRoute(async (req, res) => {
            res.json({ decisions: await db.getRecentDecisions(req.query) });
        })
    );
    app.get(
        '/api/decisions/export',
        dbRoute(async (req, res) => {
            const decisions = await db.getRecentDecisions({ limit: 200, ...req.query });
            if (req.query.format === 'json') {
                res.set('Content-Disposition', 'attachment; filename="witsml-decisions.json"');
                return res.json({ exported_at: new Date().toISOString(), count: decisions.length, decisions });
            }
            const lines = [CSV_COLUMNS.join(',')];
            for (const row of decisions) lines.push(CSV_COLUMNS.map((c) => escapeCsvCell(row[c])).join(','));
            res.set('Content-Type', 'text/csv; charset=utf-8');
            res.set('Content-Disposition', 'attachment; filename="witsml-decisions.csv"');
            return res.send(lines.join('\n') + '\n');
        })
    );
    app.get(
        '/api/batches',
        dbRoute(async (req, res) => {
            res.json({ batches: await db.getRecentBatches(req.query) });
        })
    );
    app.get('/api/alerts', (req, res) => res.json({ alerts: alerter.list(req.query.limit) }));
    app.get(
        '/api/stats',
        dbRoute(async (req, res) => {
            res.json({ ...(await db.getStats()), narration: pipeline.narratorStatus(), spool: spooler.status() });
        })
    );
    app.get(
        '/api/stats/hourly',
        dbRoute(async (req, res) => {
            res.json({ buckets: await db.getHourlyIltSummary(req.query.hours) });
        })
    );
    app.get(
        '/api/fleet/leaderboard',
        dbRoute(async (req, res) => {
            res.json({ rigs: await db.getFleetLeaderboard() });
        })
    );
    app.get('/api/cloud-sync/status', (req, res) => res.json(cloudSync.status()));
    app.post('/api/cloud-sync/trigger', requireKey, async (req, res) => res.json(await cloudSync.trigger()));

    // --- Server-sent events: decisions as they're made, narratives when they arrive ---
    app.get('/api/stream', (req, res) => {
        res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.flushHeaders();
        res.write(': connected\n\n');
        const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 25000);
        const onAssessment = (a) => res.write(`event: assessment\ndata: ${JSON.stringify(a)}\n\n`);
        const onNarration = (n) => res.write(`event: narration\ndata: ${JSON.stringify(n)}\n\n`);
        events.on('assessment', onAssessment);
        events.on('narration', onNarration);
        req.on('close', () => {
            clearInterval(heartbeat);
            events.off('assessment', onAssessment);
            events.off('narration', onNarration);
        });
    });

    app.use('/', createTelemetryRouter({ pipeline, metrics, guards: [rateLimiter, requireKey] }));

    // JSON body parse errors and anything unexpected.
    app.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
            return res.status(err.status || 400).json({ status: 'error', message: err.message });
        }
        console.error('[app] unhandled error:', err);
        return res.status(500).json({ status: 'error', message: 'Server error' });
    });

    return app;
}

module.exports = { createApp, escapeCsvCell };
