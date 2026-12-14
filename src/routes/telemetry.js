'use strict';

const express = require('express');
const { telemetrySchema, formatIssues } = require('../schemas');
const { parseWitsmlXmlToTelemetry, WitsmlError } = require('../utils/witsml-xml');

function summarize(assessment) {
    return {
        id: assessment.id,
        actual_state: assessment.actual_state,
        is_ilt: assessment.is_ilt,
        ilt_duration_seconds: assessment.ilt_duration_seconds,
        well_control_status: assessment.well_control_status,
        narration_status: assessment.narration_status,
    };
}

function createTelemetryRouter({ pipeline, guards, metrics }) {
    const router = express.Router();

    function rejectInvalid(res, body, issues) {
        const rig = typeof body?.metadata?.rig_id === 'string' ? body.metadata.rig_id : 'unknown';
        metrics.batchesTotal.inc({ rig_id: metrics.rigLabel(/^[\w.-]{1,50}$/.test(rig) ? rig : 'invalid'), status: 'validation_error' });
        return res.status(400).json({ status: 'error', message: 'Invalid telemetry window', issues });
    }

    async function accept(res, payload, format, extra = {}) {
        const { assessment } = await pipeline.ingest(payload);
        return res.status(202).json({
            status: 'accepted',
            format,
            rig_id: payload.metadata.rig_id,
            well_id: payload.metadata.well_id,
            points_ingested: payload.telemetry.length,
            decision: summarize(assessment),
            ...extra,
        });
    }

    async function handleJson(req, res) {
        const parsed = telemetrySchema.safeParse(req.body);
        if (!parsed.success) return rejectInvalid(res, req.body, formatIssues(parsed.error));
        return accept(res, parsed.data, 'json');
    }

    async function handleXml(req, res) {
        let parsedXml;
        try {
            parsedXml = parseWitsmlXmlToTelemetry(typeof req.body === 'string' ? req.body : '', {
                rigId: req.query.rig_id,
                activeOperation: req.query.active_operation,
            });
        } catch (err) {
            if (err instanceof WitsmlError) return rejectInvalid(res, null, [{ path: 'xml', message: err.message }]);
            throw err;
        }
        const parsed = telemetrySchema.safeParse(parsedXml.payload);
        if (!parsed.success) return rejectInvalid(res, parsedXml.payload, formatIssues(parsed.error));
        return accept(res, parsed.data, 'witsml_xml', { skipped_rows: parsedXml.skippedRows });
    }

    router.post('/api/v1/telemetry', ...guards, express.json({ limit: '1mb' }), handleJson);
    router.post('/api/witsml', ...guards, express.json({ limit: '1mb' }), handleJson);
    router.post('/api/v1/witsml/xml', ...guards, express.text({ type: ['application/xml', 'text/xml'], limit: '2mb' }), handleXml);
    return router;
}

module.exports = { createTelemetryRouter };
