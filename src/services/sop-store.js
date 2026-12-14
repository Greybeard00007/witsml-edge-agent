'use strict';

/**
 * SOP profiles: one default plus optional per-rig overrides.
 *
 * - The default lives in DATA_DIR/sop-config.json (a mounted volume in compose),
 *   so it survives redeploys.
 * - Per-rig profiles are written to the rig_sops table AND loaded back from it at startup
 *   (`loadFromDb`), so a restart doesn't silently revert rigs to the default.
 * - Updates are validated before anything is stored (see sopUpdateSchema).
 */

const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_SOP } = require('../config');

const SOP_KEYS = Object.keys(DEFAULT_SOP);

function pickSop(source) {
    const out = {};
    for (const key of SOP_KEYS) {
        if (source && source[key] !== undefined) out[key] = source[key];
    }
    return out;
}

function createSopStore({ dataDir, db, logger = console }) {
    const file = path.join(dataDir, 'sop-config.json');
    let defaults = { ...DEFAULT_SOP };
    const rigs = new Map();

    try {
        if (fs.existsSync(file)) {
            defaults = { ...DEFAULT_SOP, ...pickSop(JSON.parse(fs.readFileSync(file, 'utf8'))) };
        }
    } catch (err) {
        logger.warn(`[SOP] Could not read ${file}, using built-in defaults: ${err.message}`);
    }

    function get(rigId) {
        return { ...defaults, ...(rigId ? rigs.get(rigId) : undefined) };
    }

    async function update(changes, rigId) {
        const values = pickSop(changes);
        if (rigId) {
            const next = { ...get(rigId), ...values };
            rigs.set(rigId, pickSop(next));
            await db.upsertRigSop(rigId, next);
            return next;
        }
        defaults = { ...defaults, ...values };
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(file, JSON.stringify(defaults, null, 2));
        return { ...defaults };
    }

    async function loadFromDb() {
        const rows = await db.getAllRigSops();
        for (const row of rows) {
            rigs.set(row.rig_id, pickSop({ ...row, ...(row.profile || {}) }));
        }
        return rows.length;
    }

    function all() {
        return { default: { ...defaults }, rigs: Object.fromEntries([...rigs.keys()].map((id) => [id, get(id)])) };
    }

    return { get, update, loadFromDb, all };
}

module.exports = { createSopStore, SOP_KEYS };
