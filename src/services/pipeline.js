'use strict';

/**
 * Ingestion pipeline for one validated window:
 *
 *   1. store the raw window            (spooled to disk if the DB is down)
 *   2. assess it with the rules        (deterministic, synchronous)
 *   3. store the decision              (spooled if the DB is down)
 *   4. alert, stream, audit            (immediately, from the rules' result)
 *   5. queue optional LLM narration    (bounded; result stored and streamed later)
 *
 * Nothing in steps 1-4 waits on the language model.
 */

const { buildAssessment } = require('./assessment');
const { createWellControlState } = require('../utils/wellcontrol');
const { createTrendState } = require('../utils/drilling-trends');

function createPipeline({ db, sopStore, alerter, spooler, auditLog, metrics, events, logger = console }) {
    const state = { wellControl: createWellControlState(), trends: createTrendState() };
    let narrator = null;

    async function replaySpool() {
        if (spooler.status().pending_count === 0) return;
        await spooler.flush({ batch: (d) => db.insertBatch(d), decision: (d) => db.insertDecision(d) });
    }

    async function saveBatch(payload) {
        const record = { rigId: payload.metadata.rig_id, wellId: payload.metadata.well_id, payload };
        try {
            await db.insertBatch(record);
            replaySpool().catch((err) => logger.warn('[spool] replay failed:', err.message));
        } catch (err) {
            logger.error('[db] batch insert failed, spooling:', err.message);
            spooler.enqueue('batch', record);
        }
    }

    async function saveDecision(assessment) {
        try {
            return await db.insertDecision(assessment);
        } catch (err) {
            logger.error('[db] decision insert failed, spooling:', err.message);
            spooler.enqueue('decision', assessment);
            return null;
        }
    }

    function recordMetrics(a) {
        const rig = metrics.rigLabel(a.rig_id);
        metrics.decisionsTotal.inc({ rig_id: rig, actual_state: a.actual_state, is_ilt: String(a.is_ilt) });
        if (a.is_ilt) {
            metrics.iltDetections.inc({ rig_id: rig, actual_state: a.actual_state });
            metrics.iltSeconds.inc({ rig_id: rig }, a.ilt_duration_seconds);
            metrics.iltCost.inc({ rig_id: rig }, a.ilt_cost_usd);
        }
        if (a.hydraulic_status !== 'normal') {
            const severity = a.well_control.severity !== 'normal' ? a.well_control.severity : 'warning';
            metrics.wellControlEvents.inc({ rig_id: rig, event_type: a.hydraulic_status, severity });
        }
        if (a.rop_fphr !== null) metrics.rop.set({ rig_id: rig }, a.rop_fphr);
        if (a.mse_psi !== null) metrics.mse.set({ rig_id: rig }, a.mse_psi);
        if (a.mse_ratio !== null) metrics.mseRatio.set({ rig_id: rig }, a.mse_ratio);
        metrics.stickSlip.set({ rig_id: rig }, a.stick_slip_index);
        metrics.tripSpeed.set({ rig_id: rig }, a.trip_speed_fpm);
    }

    async function onNarration(assessment, result) {
        if (assessment.id !== null && assessment.id !== undefined) {
            try {
                await db.updateNarration(assessment.id, assessment.timestamp, result);
            } catch (err) {
                logger.warn('[db] narration update failed:', err.message);
            }
        }
        events.emit('narration', {
            id: assessment.id,
            rig_id: assessment.rig_id,
            timestamp: assessment.timestamp,
            narration_status: result.status,
            narrative: result.narrative,
        });
        auditLog.write({ kind: 'narration', decision_id: assessment.id, rig_id: assessment.rig_id, ...result });
    }

    async function ingest(payload) {
        const rig = metrics.rigLabel(payload.metadata.rig_id);
        metrics.batchesTotal.inc({ rig_id: rig, status: 'accepted' });
        metrics.pointsTotal.inc({ rig_id: rig }, payload.telemetry.length);

        await saveBatch(payload);

        const sop = sopStore.get(payload.metadata.rig_id);
        const assessment = buildAssessment(payload, sop, state);
        assessment.narration_status = narrator ? 'pending' : 'disabled';
        recordMetrics(assessment);

        assessment.id = await saveDecision(assessment);
        const alert = alerter.dispatch(assessment).catch((err) => logger.error('[alert] failed:', err.message));
        events.emit('assessment', assessment);
        auditLog.write({ kind: 'decision', decision: assessment });

        if (narrator && !narrator.enqueue(assessment)) {
            await onNarration(assessment, { status: 'skipped_queue_full', narrative: null, model: null, latency_ms: 0 });
        }
        return { assessment, alert };
    }

    return {
        ingest,
        onNarration,
        setNarrator(n) {
            narrator = n;
        },
        narratorStatus: () => (narrator ? narrator.status() : { enabled: false }),
        replaySpool,
    };
}

module.exports = { createPipeline };
