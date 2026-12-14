'use strict';

/**
 * Rig-to-cloud replication of decisions.
 *
 * Reads decisions with id > checkpoint, oldest first, in pages, posts each page, and
 * advances the checkpoint only after the endpoint accepts it. The checkpoint is persisted
 * in DATA_DIR so a restart neither resends nor skips. Without CLOUD_SYNC_URL it is disabled
 * and says so; it never reports records as synced when nothing was sent.
 */

const fs = require('node:fs');
const path = require('node:path');

function createCloudSync({ db, url, apiKey, dataDir, pageSize = 100, maxPages = 50, fetchImpl = fetch }) {
    const file = path.join(dataDir, 'cloud-sync.json');
    let state = { last_synced_decision_id: 0, total_synced_records: 0, last_sync_at: null };
    let lastStatus = url ? 'idle' : 'disabled';
    let lastError = null;
    let running = false;

    try {
        if (fs.existsSync(file)) state = { ...state, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch {
        // start from zero if the checkpoint file is unreadable
    }

    function save() {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(file, JSON.stringify(state, null, 2));
    }

    function status() {
        return { enabled: Boolean(url), status: lastStatus, ...state, ...(lastError ? { last_error: lastError } : {}) };
    }

    async function trigger() {
        if (!url) return { ...status(), records_synced: 0 };
        if (running) return { ...status(), records_synced: 0, note: 'sync already running' };
        running = true;
        let synced = 0;
        try {
            for (let page = 0; page < maxPages; page++) {
                const rows = await db.getDecisionsAfterId(state.last_synced_decision_id, pageSize);
                if (rows.length === 0) break;
                const res = await fetchImpl(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'X-Edge-Key': apiKey } : {}) },
                    body: JSON.stringify({ source: 'witsml-edge-agent', synced_at: new Date().toISOString(), records: rows }),
                    signal: AbortSignal.timeout(10000),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                state.last_synced_decision_id = Number(rows[rows.length - 1].id);
                state.total_synced_records += rows.length;
                state.last_sync_at = new Date().toISOString();
                synced += rows.length;
                save();
                if (rows.length < pageSize) break;
            }
            lastStatus = 'synced';
            lastError = null;
        } catch (err) {
            lastStatus = 'error';
            lastError = err.message;
        } finally {
            running = false;
        }
        return { ...status(), records_synced: synced };
    }

    return { trigger, status };
}

module.exports = { createCloudSync };
