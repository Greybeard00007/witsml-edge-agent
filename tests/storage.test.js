'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSpooler } = require('../src/utils/spooler');
const { createCloudSync } = require('../src/utils/cloud-sync');
const { createDb } = require('../src/services/db');
const { createFakeDb, tempDir, makeWindow } = require('./helpers');

describe('Edge spooler', () => {
    it('moves a record that keeps failing to the dead-letter file', async () => {
        const dir = tempDir();
        const s = createSpooler({ dir, maxAttempts: 3 });
        s.enqueue('decision', { bad: true });
        const failing = { decision: async () => Promise.reject(new Error('value too long')) };
        await s.flush(failing);
        await s.flush(failing);
        assert.equal(s.status().pending_count, 1);
        await s.flush(failing);
        assert.equal(s.status().pending_count, 0);
        assert.equal(s.status().dead_lettered_count, 1);
        assert.match(fs.readFileSync(path.join(dir, 'edge-spool.dead.jsonl'), 'utf8'), /value too long/);
    });

    it('survives a restart and counts dropped records when full', async () => {
        const dir = tempDir();
        const s = createSpooler({ dir, maxRecords: 2 });
        s.enqueue('batch', { n: 1 });
        s.enqueue('batch', { n: 2 });
        s.enqueue('batch', { n: 3 });
        assert.equal(s.status().dropped_count, 1);
        const reloaded = createSpooler({ dir, maxRecords: 2 });
        assert.equal(reloaded.status().pending_count, 2);
        const seen = [];
        await reloaded.flush({ batch: async (d) => seen.push(d.n) });
        assert.deepEqual(seen, [2, 3]);
    });
});

describe('Cloud sync', () => {
    async function seed(db, n) {
        for (let i = 0; i < n; i++) await db.insertDecision({ actual_state: 'drilling' });
    }

    it('is disabled without a URL and never claims to have synced', async () => {
        const db = createFakeDb();
        await seed(db, 5);
        const cs = createCloudSync({ db, url: '', dataDir: tempDir() });
        const r = await cs.trigger();
        assert.equal(r.status, 'disabled');
        assert.equal(r.records_synced, 0);
        assert.equal(r.last_synced_decision_id, 0);
    });

    it('pages through everything after the checkpoint (old code skipped all but the newest 100)', async () => {
        const db = createFakeDb();
        await seed(db, 250);
        const posted = [];
        const fetchImpl = async (url, init) => {
            posted.push(JSON.parse(init.body).records.length);
            return { ok: true };
        };
        const dataDir = tempDir();
        const cs = createCloudSync({ db, url: 'http://cloud.test/ingest', dataDir, fetchImpl });
        const r = await cs.trigger();
        assert.equal(r.records_synced, 250);
        assert.deepEqual(posted, [100, 100, 50]);
        // checkpoint persisted: a new instance resumes, sends nothing twice
        const again = createCloudSync({ db, url: 'http://cloud.test/ingest', dataDir, fetchImpl });
        assert.equal(again.status().last_synced_decision_id, 250);
        assert.equal((await again.trigger()).records_synced, 0);
    });

    it('does not advance the checkpoint when the endpoint fails', async () => {
        const db = createFakeDb();
        await seed(db, 3);
        const cs = createCloudSync({
            db,
            url: 'http://cloud.test',
            dataDir: tempDir(),
            fetchImpl: async () => ({ ok: false, status: 502 }),
        });
        const r = await cs.trigger();
        assert.equal(r.status, 'error');
        assert.equal(r.last_synced_decision_id, 0);
    });
});

describe('Database layer (fake pool, SQL inspected)', () => {
    function fakePool(rows = [{ id: 7 }]) {
        const calls = [];
        return { calls, query: async (sql, params) => (calls.push({ sql, params }), { rows }) };
    }

    it('stamps batches with the window end, not NOW()', async () => {
        const pool = fakePool();
        const w = makeWindow('drilling');
        await createDb(pool).insertBatch({ rigId: 'Rig-1', wellId: 'Well-1', payload: w });
        assert.match(pool.calls[0].sql, /INSERT INTO telemetry_batches \(timestamp/);
        assert.equal(pool.calls[0].params[0], w.metadata.window_end);
    });

    it('writes NULL, not 0, for an unmeasured ROP and returns the new id', async () => {
        const pool = fakePool();
        const id = await createDb(pool).insertDecision({ timestamp: 't', rop_fphr: null, mse_psi: null, is_ilt: false });
        assert.equal(id, 7);
        assert.equal(pool.calls[0].params[10], null);
        assert.equal(pool.calls[0].params[11], null);
    });

    it('applies migrations in order, once each, inside a transaction', async () => {
        const dir = tempDir();
        fs.writeFileSync(path.join(dir, '001_a.sql'), 'SELECT 1;');
        fs.writeFileSync(path.join(dir, '002_b.sql'), 'SELECT 2;');
        const pool = {
            calls: [],
            async query(sql) {
                this.calls.push(sql);
                return { rows: /SELECT name FROM schema_migrations/.test(sql) ? [{ name: '001_a.sql' }] : [] };
            },
        };
        const ran = await createDb(pool).migrate(dir);
        assert.deepEqual(ran, ['002_b.sql']);
        assert.deepEqual(pool.calls.slice(2), ['BEGIN', 'SELECT 2;', 'INSERT INTO schema_migrations (name) VALUES ($1)', 'COMMIT']);
    });

    it('clamps limits and parameterises filters', async () => {
        const pool = fakePool([]);
        await createDb(pool).getRecentDecisions({ limit: '99999', rig_id: "x'; DROP TABLE x;--", is_ilt: 'true' });
        assert.deepEqual(pool.calls[0].params, ["x'; DROP TABLE x;--", true, 500]);
    });

    it('the real migrations exist and 002 makes ROP/MSE nullable', () => {
        const files = fs.readdirSync(path.join(__dirname, '..', 'migrations'));
        assert.deepEqual(files, ['001_init.sql', '002_rules_and_narration.sql', '003_narration_prompt_and_tokens.sql']);
        const m2 = fs.readFileSync(path.join(__dirname, '..', 'migrations', '002_rules_and_narration.sql'), 'utf8');
        assert.match(m2, /rop_fphr DROP DEFAULT/);
    });
});
