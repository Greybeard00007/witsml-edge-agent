'use strict';

/** OpenAPI 3.1 description of the agent's HTTP API, and a small HTML index of it. */

const { OPERATIONS } = require('../config');
const { version } = require('../../package.json');

const ok = (description) => ({ 200: { description } });
const key = [{ edgeKey: [] }, { bearer: [] }];

function getOpenApiSpec() {
    return {
        openapi: '3.1.0',
        info: {
            title: 'WITSML Edge Agent API',
            version,
            description:
                'Rig-edge WITSML telemetry agent. Deterministic SOP rules decide ILT and raise well control flags; ' +
                'an optional local LLM (Ollama) adds a checked plain-language narrative afterwards and never changes a decision.',
        },
        components: {
            securitySchemes: {
                edgeKey: { type: 'apiKey', in: 'header', name: 'X-Edge-Key' },
                bearer: { type: 'http', scheme: 'bearer' },
            },
        },
        paths: {
            '/health': { get: { summary: 'Liveness probe', responses: ok('Process is up') } },
            '/ready': {
                get: {
                    summary: 'Readiness: 200 when decisions can be stored (DB up), 503 otherwise. Reports Ollama separately.',
                    responses: { 200: { description: 'Ready' }, 503: { description: 'Database unavailable' } },
                },
            },
            '/metrics': { get: { summary: 'Prometheus metrics', responses: ok('Prometheus text format') } },
            '/api/v1/telemetry': {
                post: {
                    summary: 'Ingest a JSON telemetry window (oilfield units)',
                    description: `active_operation is one of: ${OPERATIONS.join(', ')}. Windows may span at most 1 h.`,
                    security: key,
                    responses: {
                        202: { description: 'Assessed and stored; narration queued' },
                        400: { description: 'Validation error with issue list' },
                        401: { description: 'Missing or invalid API key' },
                        429: { description: 'Rate limited' },
                    },
                },
            },
            '/api/v1/witsml/xml': {
                post: {
                    summary: 'Ingest a WITSML 1.4.1.1 <logs> document. Query: rig_id, active_operation (required).',
                    description: 'Curve units are read from unitList / logCurveInfo and converted. WITSML 2.0 is not supported.',
                    security: key,
                    responses: { 202: { description: 'Assessed and stored' }, 400: { description: 'Unsupported or malformed log' } },
                },
            },
            '/api/witsml': { post: { summary: 'Alias of /api/v1/telemetry', security: key, responses: ok('See /api/v1/telemetry') } },
            '/api/sops': {
                get: { summary: 'Effective SOP profile (default, or ?rig_id=)', responses: ok('SOP profile') },
                post: {
                    summary: 'Update the default or a rig SOP profile (validated ranges)',
                    security: key,
                    responses: ok('Updated profile'),
                },
            },
            '/api/sops/profiles': { get: { summary: 'Default and per-rig SOP profiles', responses: ok('Profiles') } },
            '/api/decisions': { get: { summary: 'Recent decisions (?limit=&rig_id=&well_id=&is_ilt=)', responses: ok('Decisions') } },
            '/api/decisions/export': { get: { summary: 'Decisions as CSV (default) or JSON (?format=json)', responses: ok('File') } },
            '/api/batches': { get: { summary: 'Recent raw telemetry windows', responses: ok('Batches') } },
            '/api/alerts': { get: { summary: 'Recent ILT and well control alerts (in memory, last 50)', responses: ok('Alerts') } },
            '/api/stats': { get: { summary: 'KPI summary, narration and spool status', responses: ok('Stats') } },
            '/api/stats/hourly': { get: { summary: 'Hourly ILT rollup (?hours=24)', responses: ok('Buckets') } },
            '/api/fleet/leaderboard': { get: { summary: 'Per-rig ILT rate, ROP, MSE and well control flags', responses: ok('Rigs') } },
            '/api/cloud-sync/status': { get: { summary: 'Cloud replication checkpoint and status', responses: ok('Status') } },
            '/api/cloud-sync/trigger': {
                post: { summary: 'Replicate decisions newer than the checkpoint', security: key, responses: ok('Result') },
            },
            '/api/stream': { get: { summary: 'Server-sent events: `assessment` and `narration`', responses: ok('text/event-stream') } },
        },
    };
}

const escapeHtml = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function renderApiDocsHtml() {
    const spec = getOpenApiSpec();
    const rows = Object.entries(spec.paths)
        .flatMap(([p, methods]) =>
            Object.entries(methods).map(
                ([method, meta]) =>
                    `<tr><td><span class="method ${method}">${method.toUpperCase()}</span></td><td><code>${escapeHtml(p)}</code></td>` +
                    `<td>${escapeHtml(meta.summary)}${meta.security ? ' <em>(API key)</em>' : ''}</td></tr>`
            )
        )
        .join('');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(spec.info.title)}</title>
  <style>
    body { background: #0f172a; color: #e2e8f0; font-family: monospace; padding: 28px; margin: 0; }
    h1 { color: #38bdf8; margin-top: 0; } a { color: #38bdf8; }
    table { width: 100%; border-collapse: collapse; margin-top: 18px; background: #1e293b; }
    th, td { padding: 10px 14px; border-bottom: 1px solid #334155; text-align: left; }
    .method { padding: 3px 8px; border-radius: 4px; font-weight: bold; font-size: 11px; }
    .method.get { background: #0284c7; color: #fff; } .method.post { background: #10b981; color: #0f172a; }
  </style>
</head>
<body>
  <h1>${escapeHtml(spec.info.title)} (v${escapeHtml(spec.info.version)})</h1>
  <p>${escapeHtml(spec.info.description)}</p>
  <p><a href="/openapi.json">OpenAPI JSON</a> | <a href="/">Dashboard</a></p>
  <table><thead><tr><th>Method</th><th>Path</th><th>Description</th></tr></thead><tbody>${rows}</tbody></table>
</body>
</html>`;
}

module.exports = { getOpenApiSpec, renderApiDocsHtml };
