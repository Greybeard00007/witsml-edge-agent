'use strict';

/**
 * WITSML 1.4.1.1 <logs>/<log> parser.
 *
 * - Parses with a real XML parser (namespaces stripped), not regexes.
 * - Reads each curve's unit from <logData><unitList> or <logCurveInfo><unit>
 *   and converts into oilfield units. A curve without a known unit is an error.
 * - TVCA (total active pit volume) is pit VOLUME, not gain: gain is computed later
 *   as the change across the window.
 * - WITSML has no rig or operation in a log, so rig_id and active_operation
 *   come from the request (query string), not from the document.
 * - WITSML 2.0 (Energistics ML / ETP) is not supported and is rejected explicitly.
 */

const { XMLParser } = require('fast-xml-parser');
const { converterFor } = require('./units');

const MNEMONIC_MAP = Object.freeze({
    TIME: 'timestamp',
    DTIM: 'timestamp',
    DEPT: 'hole_depth_ft',
    DMEA: 'hole_depth_ft',
    HDTH: 'hole_depth_ft',
    DBTM: 'bit_depth_ft',
    BDTH: 'bit_depth_ft',
    BPOS: 'block_pos_ft',
    HKLA: 'hook_load_klbs',
    HKLD: 'hook_load_klbs',
    SWOB: 'wob_klbs',
    WOB: 'wob_klbs',
    SPPA: 'spp_psi',
    MFIA: 'flow_in_gpm',
    TFLO: 'flow_in_gpm',
    MFOA: 'flow_out_gpm',
    TVCA: 'pit_volume_bbl',
    TVA: 'pit_volume_bbl',
    PVT: 'pit_volume_bbl',
    GASA: 'gas_units',
    ECDT: 'ecd_ppg',
    ECDA: 'ecd_ppg',
    TQA: 'torque_klbft',
    RPMA: 'rpm',
    RPM: 'rpm',
    SRPM: 'rpm',
});

/** Channels every sample must carry (the core of the canonical schema). */
const REQUIRED_FIELDS = Object.freeze([
    'timestamp',
    'hole_depth_ft',
    'bit_depth_ft',
    'block_pos_ft',
    'hook_load_klbs',
    'wob_klbs',
    'spp_psi',
    'flow_in_gpm',
    'rpm',
]);

class WitsmlError extends Error {}

const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    parseTagValue: false,
    trimValues: true,
    isArray: (name) => ['log', 'logCurveInfo', 'data'].includes(name),
});

function text(node) {
    if (node === undefined || node === null) return '';
    if (typeof node === 'object') return String(node['#text'] ?? '').trim();
    return String(node).trim();
}

function splitList(value) {
    return text(value)
        .split(',')
        .map((s) => s.trim());
}

function parseWitsmlXmlToTelemetry(xmlString, { rigId, activeOperation } = {}) {
    if (typeof xmlString !== 'string' || !xmlString.trim().startsWith('<')) {
        throw new WitsmlError('Body is not XML');
    }
    let doc;
    try {
        doc = parser.parse(xmlString, true);
    } catch (err) {
        throw new WitsmlError(`Malformed XML: ${err.message}`);
    }

    if (!doc.logs) {
        if (doc.Log || /energistics|energyml/i.test(xmlString)) {
            throw new WitsmlError('WITSML 2.0 (Energistics ML) is not supported; send a WITSML 1.4.1.1 <logs> document');
        }
        throw new WitsmlError('Expected a WITSML 1.4.1.1 <logs> root element');
    }
    const log = doc.logs.log?.[0];
    if (!log) throw new WitsmlError('<logs> contains no <log>');

    const wellId = text(log.nameWell) || text(log['@_uidWell']);
    const logData = log.logData;
    if (!logData) throw new WitsmlError('<log> has no <logData>');

    // Mnemonics: prefer <mnemonicList>, fall back to <logCurveInfo> order.
    const curves = log.logCurveInfo || [];
    const mnemonics = logData.mnemonicList
        ? splitList(logData.mnemonicList).map((m) => m.toUpperCase())
        : curves.map((c) => text(c.mnemonic).toUpperCase());
    if (mnemonics.length === 0) throw new WitsmlError('No <mnemonicList> or <logCurveInfo> definitions');

    // Units: <unitList> if present, else each curve's <unit>.
    const curveUnits = new Map(curves.map((c) => [text(c.mnemonic).toUpperCase(), text(c.unit)]));
    const unitList = logData.unitList ? splitList(logData.unitList) : null;
    const unitOf = (mnemonic, idx) => (unitList ? unitList[idx] : curveUnits.get(mnemonic));

    const columns = [];
    const seen = new Set();
    mnemonics.forEach((mnemonic, idx) => {
        const field = MNEMONIC_MAP[mnemonic];
        if (!field || seen.has(field)) return;
        seen.add(field);
        if (field === 'timestamp') {
            columns.push({ idx, field, convert: null });
            return;
        }
        const unit = unitOf(mnemonic, idx);
        if (unit === undefined || unit === '') {
            throw new WitsmlError(`Curve ${mnemonic} has no unit; units are required`);
        }
        try {
            columns.push({ idx, field, convert: converterFor(field, unit) });
        } catch (err) {
            throw new WitsmlError(`Curve ${mnemonic}: ${err.message}`);
        }
    });

    const missing = REQUIRED_FIELDS.filter((f) => !seen.has(f));
    if (missing.length > 0) {
        throw new WitsmlError(`Log is missing required channels: ${missing.join(', ')}`);
    }

    const telemetry = [];
    let skipped = 0;
    for (const row of logData.data || []) {
        const values = splitList(row);
        const point = {};
        let complete = true;
        for (const { idx, field, convert } of columns) {
            const raw = values[idx];
            if (raw === undefined || raw === '') {
                if (REQUIRED_FIELDS.includes(field)) complete = false;
                continue;
            }
            if (field === 'timestamp') {
                const t = new Date(raw);
                if (Number.isNaN(t.getTime())) complete = false;
                else point.timestamp = t.toISOString();
                continue;
            }
            const num = Number(raw);
            if (!Number.isFinite(num)) {
                if (REQUIRED_FIELDS.includes(field)) complete = false;
                continue;
            }
            point[field] = Number(convert(num).toFixed(4));
        }
        if (complete) telemetry.push(point);
        else skipped += 1;
    }
    if (telemetry.length === 0) {
        throw new WitsmlError('No complete <data> rows (every row needs a time and all core channels)');
    }

    telemetry.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const times = telemetry.map((p) => Date.parse(p.timestamp));
    const gaps = times
        .slice(1)
        .map((t, i) => (t - times[i]) / 1000)
        .filter((g) => g > 0);
    const interval = gaps.length > 0 ? Math.max(1, Math.round(Math.min(...gaps))) : 1;
    const first = times[0];
    const last = times[times.length - 1];

    return {
        payload: {
            metadata: {
                well_id: wellId,
                rig_id: rigId,
                window_start: new Date(first).toISOString(),
                window_end: new Date(Math.max(last, first + interval * 1000)).toISOString(),
                interval_seconds: interval,
                active_operation: activeOperation,
            },
            telemetry,
        },
        skippedRows: skipped,
    };
}

module.exports = { parseWitsmlXmlToTelemetry, WitsmlError, MNEMONIC_MAP, REQUIRED_FIELDS };
