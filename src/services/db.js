'use strict';

/**
 * TimescaleDB access. `createDb(pool)` takes anything with a pg-style `query(sql, params)`,
 * so tests pass a fake pool and never touch the network.
 *
 * Timestamps: every row is stamped with the END OF ITS TELEMETRY WINDOW, not with the
 * time it was inserted, so data replayed from the edge spool lands in the right hour.
 */

const fs = require('node:fs');
const path = require('node:path');

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'migrations');

const DECISION_COLUMNS = `id, timestamp, window_start, rig_id, well_id, declared_op, actual_state, is_ilt,
    ilt_duration_seconds, ilt_cost_usd::float AS ilt_cost_usd, justification,
    rop_fphr::float AS rop_fphr, mse_psi::float AS mse_psi, mse_ratio::float AS mse_ratio,
    hydraulic_status, well_control_status, stick_slip_index::float AS stick_slip_index,
    vibration_status, tripping_speed_fpm::float AS trip_speed_fpm,
    narrative, narration_status, narration_model, narration_latency_ms,
    narration_prompt_version, narration_prompt_tokens, narration_completion_tokens`;

function clampInt(value, fallback, min, max) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
}

function createDb(pool) {
    async function migrate(dir = MIGRATIONS_DIR) {
        await pool.query(
            'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())'
        );
        const { rows } = await pool.query('SELECT name FROM schema_migrations');
        const applied = new Set(rows.map((r) => r.name));
        const files = fs
            .readdirSync(dir)
            .filter((f) => f.endsWith('.sql'))
            .sort();
        const ran = [];
        for (const file of files) {
            if (applied.has(file)) continue;
            const sql = fs.readFileSync(path.join(dir, file), 'utf8');
            await pool.query('BEGIN');
            try {
                await pool.query(sql);
                await pool.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
                await pool.query('COMMIT');
                ran.push(file);
            } catch (err) {
                await pool.query('ROLLBACK').catch(() => {});
                throw new Error(`Migration ${file} failed: ${err.message}`, { cause: err });
            }
        }
        return ran;
    }

    async function insertBatch({ rigId, wellId, payload }) {
        await pool.query('INSERT INTO telemetry_batches (timestamp, rig_id, well_id, payload) VALUES ($1, $2, $3, $4)', [
            payload.metadata.window_end,
            rigId,
            wellId,
            JSON.stringify(payload),
        ]);
    }

    /** Inserts a decision and returns its id. */
    async function insertDecision(d) {
        const { rows } = await pool.query(
            `INSERT INTO ai_decisions
               (timestamp, window_start, rig_id, well_id, declared_op, actual_state, is_ilt, ilt_duration_seconds,
                ilt_cost_usd, justification, rop_fphr, mse_psi, mse_ratio, hydraulic_status, well_control_status,
                stick_slip_index, vibration_status, tripping_speed_fpm, narration_status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
             RETURNING id`,
            [
                d.timestamp,
                d.window_start,
                d.rig_id,
                d.well_id,
                d.declared_op,
                d.actual_state,
                d.is_ilt,
                d.ilt_duration_seconds,
                d.ilt_cost_usd,
                d.justification,
                d.rop_fphr,
                d.mse_psi,
                d.mse_ratio,
                d.hydraulic_status,
                d.well_control_status,
                d.stick_slip_index,
                d.vibration_status,
                d.trip_speed_fpm,
                d.narration_status,
            ]
        );
        return rows[0]?.id ?? null;
    }

    async function updateNarration(id, timestamp, n) {
        await pool.query(
            `UPDATE ai_decisions
                SET narrative = $3, narration_status = $4, narration_model = $5, narration_latency_ms = $6,
                    narration_prompt_version = $7, narration_prompt_tokens = $8, narration_completion_tokens = $9
              WHERE id = $1 AND timestamp = $2`,
            [
                id,
                timestamp,
                n.narrative,
                n.status,
                n.model,
                n.latency_ms,
                n.prompt_version ?? null,
                n.prompt_tokens ?? null,
                n.completion_tokens ?? null,
            ]
        );
    }

    async function upsertRigSop(rigId, sop) {
        await pool.query(
            `INSERT INTO rig_sops (rig_id, min_wob, min_rpm, min_flow, max_conn_time, rig_day_rate_usd, profile, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
             ON CONFLICT (rig_id) DO UPDATE SET
               min_wob = EXCLUDED.min_wob, min_rpm = EXCLUDED.min_rpm, min_flow = EXCLUDED.min_flow,
               max_conn_time = EXCLUDED.max_conn_time, rig_day_rate_usd = EXCLUDED.rig_day_rate_usd,
               profile = EXCLUDED.profile, updated_at = NOW()`,
            [rigId, sop.min_wob, sop.min_rpm, sop.min_flow, sop.max_conn_time, sop.rig_day_rate_usd, JSON.stringify(sop)]
        );
    }

    async function getAllRigSops() {
        const { rows } = await pool.query(
            `SELECT rig_id, min_wob::float AS min_wob, min_rpm::float AS min_rpm, min_flow::float AS min_flow,
                    max_conn_time, rig_day_rate_usd::float AS rig_day_rate_usd, profile, updated_at
               FROM rig_sops ORDER BY rig_id`
        );
        return rows;
    }

    async function getRecentDecisions(opts = {}) {
        const limit = clampInt(opts.limit, 25, 1, 500);
        const conditions = [];
        const values = [];
        if (opts.rig_id) {
            values.push(String(opts.rig_id));
            conditions.push(`rig_id = $${values.length}`);
        }
        if (opts.well_id) {
            values.push(String(opts.well_id));
            conditions.push(`well_id = $${values.length}`);
        }
        if (opts.is_ilt === 'true' || opts.is_ilt === 'false' || typeof opts.is_ilt === 'boolean') {
            values.push(opts.is_ilt === true || opts.is_ilt === 'true');
            conditions.push(`is_ilt = $${values.length}`);
        }
        values.push(limit);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const { rows } = await pool.query(
            `SELECT ${DECISION_COLUMNS} FROM ai_decisions ${where} ORDER BY timestamp DESC LIMIT $${values.length}`,
            values
        );
        return rows;
    }

    /** Decisions with id greater than `afterId`, oldest first. For cloud sync. */
    async function getDecisionsAfterId(afterId, limit) {
        const { rows } = await pool.query(`SELECT ${DECISION_COLUMNS} FROM ai_decisions WHERE id > $1 ORDER BY id ASC LIMIT $2`, [
            afterId,
            limit,
        ]);
        return rows;
    }

    async function getRecentBatches(opts = {}) {
        const limit = clampInt(opts.limit, 10, 1, 100);
        const values = [];
        let where = '';
        if (opts.rig_id) {
            values.push(String(opts.rig_id));
            where = 'WHERE rig_id = $1';
        }
        values.push(limit);
        const { rows } = await pool.query(
            `SELECT id, timestamp, rig_id, well_id, payload FROM telemetry_batches ${where}
              ORDER BY timestamp DESC LIMIT $${values.length}`,
            values
        );
        return rows;
    }

    async function getHourlyIltSummary(hours) {
        const safeHours = clampInt(hours, 24, 1, 720);
        const { rows } = await pool.query(
            `SELECT time_bucket('1 hour', timestamp) AS bucket, rig_id,
                    COUNT(*)::int AS total_decisions,
                    COUNT(*) FILTER (WHERE is_ilt)::int AS ilt_events,
                    COALESCE(SUM(ilt_duration_seconds) FILTER (WHERE is_ilt), 0)::int AS ilt_seconds,
                    COALESCE(ROUND(SUM(ilt_cost_usd) FILTER (WHERE is_ilt), 2), 0)::float AS ilt_cost_usd
               FROM ai_decisions
              WHERE timestamp >= NOW() - make_interval(hours => $1)
              GROUP BY bucket, rig_id ORDER BY bucket DESC`,
            [safeHours]
        );
        return rows;
    }

    async function getStats() {
        const batches = await pool.query('SELECT COUNT(*)::int AS total_batches FROM telemetry_batches');
        const decisions = await pool.query(`
            SELECT COUNT(*)::int AS total_decisions,
                   COUNT(*) FILTER (WHERE is_ilt)::int AS ilt_count,
                   COUNT(*) FILTER (WHERE NOT is_ilt)::int AS normal_count,
                   COALESCE(SUM(ilt_duration_seconds) FILTER (WHERE is_ilt), 0)::int AS total_ilt_seconds,
                   COALESCE(ROUND(SUM(ilt_cost_usd) FILTER (WHERE is_ilt), 2), 0)::float AS total_ilt_cost_usd,
                   ROUND(AVG(rop_fphr) FILTER (WHERE rop_fphr > 0), 2)::float AS avg_rop_fphr,
                   ROUND(AVG(mse_psi) FILTER (WHERE mse_psi > 0), 0)::float AS avg_mse_psi,
                   COUNT(*) FILTER (WHERE narration_status = 'accepted')::int AS narrations_accepted,
                   COUNT(*) FILTER (WHERE narration_status LIKE 'rejected%')::int AS narrations_rejected
              FROM ai_decisions`);
        return { total_batches: batches.rows[0].total_batches, ...decisions.rows[0] };
    }

    async function getFleetLeaderboard() {
        const { rows } = await pool.query(`
            SELECT rig_id, MAX(well_id) AS well_id,
                   COUNT(*)::int AS total_decisions,
                   COUNT(*) FILTER (WHERE is_ilt)::int AS ilt_events,
                   ROUND((COUNT(*) FILTER (WHERE is_ilt)::numeric / GREATEST(COUNT(*), 1)) * 100, 1)::float AS ilt_rate_pct,
                   COALESCE(SUM(ilt_duration_seconds) FILTER (WHERE is_ilt), 0)::int AS total_ilt_seconds,
                   COALESCE(ROUND(SUM(ilt_cost_usd) FILTER (WHERE is_ilt), 2), 0)::float AS total_ilt_cost_usd,
                   ROUND(AVG(rop_fphr) FILTER (WHERE rop_fphr > 0), 2)::float AS avg_rop_fphr,
                   ROUND(AVG(mse_psi) FILTER (WHERE mse_psi > 0), 0)::float AS avg_mse_psi,
                   COUNT(*) FILTER (WHERE COALESCE(well_control_status, hydraulic_status)
                                    IN ('kick_warning', 'lost_circulation'))::int AS well_control_incidents,
                   MAX(timestamp) AS last_active
              FROM ai_decisions
             WHERE rig_id IS NOT NULL
             GROUP BY rig_id
             ORDER BY ilt_rate_pct ASC, avg_rop_fphr DESC NULLS LAST`);
        return rows;
    }

    async function checkHealth() {
        const start = Date.now();
        try {
            await pool.query('SELECT 1');
            return { ok: true, latency_ms: Date.now() - start };
        } catch (err) {
            return { ok: false, latency_ms: Date.now() - start, error: err.message };
        }
    }

    return {
        migrate,
        insertBatch,
        insertDecision,
        updateNarration,
        upsertRigSop,
        getAllRigSops,
        getRecentDecisions,
        getDecisionsAfterId,
        getRecentBatches,
        getHourlyIltSummary,
        getStats,
        getFleetLeaderboard,
        checkHealth,
        end: () => (pool.end ? pool.end() : Promise.resolve()),
    };
}

module.exports = { createDb, MIGRATIONS_DIR };
