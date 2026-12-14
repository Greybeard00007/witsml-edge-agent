'use strict';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildTestApp, listen, makeWindow, repeat } = require('./helpers');

const post = (url, body, headers = {}) =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

const servers = [];
async function start(opts) {
    const t = buildTestApp(opts);
    const s = await listen(t.app);
    servers.push(s);
    return { ...t, url: s.url };
}
after(() => Promise.all(servers.map((s) => s.close())));

const goodNarrative = async (facts) => ({
    output: {
        verdict: facts.some((f) => /outside SOP/.test(f)) ? 'ilt' : 'no_ilt',
        narrative: 'The window was assessed against the SOP minimums; any well control flag is reported separately.',
    },
});

describe('Ingestion API', () => {
    it('accepts a window, stores batch and decision, returns the rule verdict', async () => {
        const t = await start({});
        const res = await post(`${t.url}/api/v1/telemetry`, makeWindow('drilling', repeat(30, { wob_klbs: 2 })));
        assert.equal(res.status, 202);
        const body = await res.json();
        assert.equal(body.decision.is_ilt, true);
        assert.equal(body.decision.ilt_duration_seconds, 300);
        assert.equal(body.decision.narration_status, 'disabled');
        assert.equal(t.db.state.batches.length, 1);
        assert.equal(t.db.state.decisions[0].timestamp, makeWindow('drilling', repeat(30)).metadata.window_end);
    });

    it('rejects invalid input with 400 and the issue list', async () => {
        const t = await start({});
        const w = makeWindow('drilling');
        w.metadata.rig_id = '<script>';
        const res = await post(`${t.url}/api/v1/telemetry`, w);
        assert.equal(res.status, 400);
        assert.equal((await res.json()).issues[0].path, 'metadata.rig_id');
        assert.equal(t.db.state.batches.length, 0);
    });

    it('alerts on a kick immediately, before narration finishes', async () => {
        let release;
        const gate = new Promise((r) => (release = r));
        const t = await start({
            generate: async (facts) => {
                await gate;
                return goodNarrative(facts);
            },
            timeoutMs: 5000,
        });
        const kick = makeWindow('drilling', repeat(3, { flow_out_gpm: 440 }));
        const res = await post(`${t.url}/api/v1/telemetry`, kick);
        assert.equal(res.status, 202);
        assert.equal((await res.json()).decision.well_control_status, 'kick_warning');
        await new Promise((r) => setImmediate(r));
        const alerts = await (await fetch(`${t.url}/api/alerts`)).json();
        assert.equal(alerts.alerts[0].event, 'well_control_flag', 'alert exists while the model is still blocked');
        assert.equal(t.db.state.narrations.length, 0);
        release();
        await t.narrator.idle();
        assert.equal(t.db.state.narrations[0].status, 'accepted');
    });

    it('a model that contradicts the rules cannot change the stored decision', async () => {
        const t = await start({
            generate: async () => ({ output: { verdict: 'ilt', narrative: 'WOB 18 klbs is below the minimum of 5 klbs.' } }),
        });
        await post(`${t.url}/api/v1/telemetry`, makeWindow('drilling', repeat(3)));
        await t.narrator.idle();
        const d = t.db.state.decisions[0];
        assert.equal(d.is_ilt, false);
        assert.equal(d.narrative, null);
        assert.equal(d.narration_status, 'rejected_verdict_mismatch');
    });

    it('spools to disk when the database is down, keeping the window timestamp, and replays later', async () => {
        const t = await start({});
        t.db.state.down = true;
        const w = makeWindow('connection', repeat(25, { wob_klbs: 0, rpm: 0, flow_in_gpm: 0 }));
        assert.equal((await post(`${t.url}/api/v1/telemetry`, w)).status, 202);
        assert.equal(t.spooler.status().pending_count, 2);
        t.db.state.down = false;
        await post(`${t.url}/api/v1/telemetry`, makeWindow('drilling'));
        await t.pipeline.replaySpool();
        assert.equal(t.spooler.status().pending_count, 0);
        const replayed = t.db.state.decisions.find((d) => d.declared_op === 'connection');
        assert.equal(replayed.timestamp, w.metadata.window_end);
    });

    it('accepts WITSML XML with rig_id and active_operation from the query string', async () => {
        const t = await start({});
        const xml = fs.readFileSync(path.join(__dirname, 'fixtures', 'witsml-1411-metric.xml'), 'utf8');
        const res = await fetch(`${t.url}/api/v1/witsml/xml?rig_id=Rig-7&active_operation=drilling`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/xml' },
            body: xml,
        });
        assert.equal(res.status, 202);
        const body = await res.json();
        assert.equal(body.points_ingested, 3);
        assert.equal(body.skipped_rows, 1);
        assert.equal(body.decision.well_control_status, 'normal');
        const missing = await fetch(`${t.url}/api/v1/witsml/xml`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/xml' },
            body: xml,
        });
        assert.equal(missing.status, 400);
    });
});

describe('SOP API', () => {
    it('rejects NaN and out-of-range values', async () => {
        const t = await start({});
        assert.equal((await post(`${t.url}/api/sops`, { min_wob: 'abc' })).status, 400);
        assert.equal((await post(`${t.url}/api/sops`, { min_rpm: -3 })).status, 400);
        assert.equal((await (await fetch(`${t.url}/api/sops`)).json()).min_wob, 5);
    });

    it('stores per-rig profiles in the DB and reloads them after a restart', async () => {
        const t = await start({});
        const res = await post(`${t.url}/api/sops?rig_id=Rig-9`, { min_wob: 12, max_trip_speed_fpm: 60 });
        assert.equal(res.status, 200);
        // simulate a restart: new store on the same DB
        const { createSopStore } = require('../src/services/sop-store');
        const fresh = createSopStore({ dataDir: t.dataDir, db: t.db });
        assert.equal(fresh.get('Rig-9').min_wob, 5);
        await fresh.loadFromDb();
        assert.equal(fresh.get('Rig-9').min_wob, 12);
        assert.equal(fresh.get('Rig-9').max_trip_speed_fpm, 60);
    });

    it('persists the default profile in the data directory', async () => {
        const t = await start({});
        await post(`${t.url}/api/sops`, { min_flow: 150 });
        const saved = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'sop-config.json'), 'utf8'));
        assert.equal(saved.min_flow, 150);
    });
});

describe('Security and operations', () => {
    it('requires the API key on writes when configured, and accepts Bearer', async () => {
        const t = await start({ apiKey: 's3cret' });
        const w = makeWindow('drilling');
        assert.equal((await post(`${t.url}/api/v1/telemetry`, w)).status, 401);
        assert.equal((await post(`${t.url}/api/v1/telemetry`, w, { 'X-Edge-Key': 'wrong' })).status, 401);
        assert.equal((await post(`${t.url}/api/v1/telemetry`, w, { 'X-Edge-Key': 's3cret' })).status, 202);
        assert.equal((await post(`${t.url}/api/sops`, { min_wob: 6 }, { Authorization: 'Bearer s3cret' })).status, 200);
        assert.equal((await fetch(`${t.url}/api/decisions`)).status, 200, 'reads stay open');
    });

    it('rate-limits ingestion per client', async () => {
        const t = await start({ rateLimitPerMin: 2 });
        const w = makeWindow('drilling');
        await post(`${t.url}/api/v1/telemetry`, w);
        await post(`${t.url}/api/v1/telemetry`, w);
        const third = await post(`${t.url}/api/v1/telemetry`, w);
        assert.equal(third.status, 429);
        assert.equal(third.headers.get('x-ratelimit-remaining'), '0');
    });

    it('/ready is 503 when the database is down and 200 without Ollama', async () => {
        const t = await start({});
        const ready = await fetch(`${t.url}/ready`);
        assert.equal(ready.status, 200);
        assert.equal((await ready.json()).status, 'ready_without_narration');
        t.db.state.down = true;
        assert.equal((await fetch(`${t.url}/ready`)).status, 503);
        assert.equal((await fetch(`${t.url}/api/decisions`)).status, 503, 'reads report the outage instead of an empty list');
    });

    it('CSV export escapes formula injection', async () => {
        const { escapeCsvCell } = require('../src/app');
        assert.equal(escapeCsvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
        assert.equal(escapeCsvCell(null), '');
    });

    it('metrics use bounded labels', async () => {
        const t = await start({});
        await post(`${t.url}/api/v1/telemetry`, makeWindow('drilling'));
        const text = await (await fetch(`${t.url}/metrics`)).text();
        assert.match(text, /witsml_decisions_total\{rig_id="Rig-1",actual_state="drilling",is_ilt="false"\} 1/);
        assert.doesNotMatch(text, /well_id=/);
    });

    it('serves the OpenAPI spec and docs page', async () => {
        const t = await start({});
        const spec = await (await fetch(`${t.url}/openapi.json`)).json();
        assert.equal(spec.openapi, '3.1.0');
        assert.ok(spec.paths['/api/v1/witsml/xml']);
        assert.equal((await fetch(`${t.url}/api/docs`)).status, 200);
    });
});
