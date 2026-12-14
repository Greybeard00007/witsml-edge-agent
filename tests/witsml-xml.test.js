'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseWitsmlXmlToTelemetry, WitsmlError } = require('../src/utils/witsml-xml');
const { converterFor } = require('../src/utils/units');
const { telemetrySchema } = require('../src/schemas');
const { evaluateWellControl } = require('../src/utils/wellcontrol');
const { sop } = require('./helpers');

const metricXml = fs.readFileSync(path.join(__dirname, 'fixtures', 'witsml-1411-metric.xml'), 'utf8');
const opts = { rigId: 'Rig-7', activeOperation: 'drilling' };

const oilfieldXml = (rows, units = 's,ft,ft,ft,klbf,klbf,psi,galUS/min,rpm') => `<logs version="1.4.1.1">
  <log uidWell="W1"><nameWell>Well-A</nameWell>
    <logData>
      <mnemonicList>TIME,DEPT,DBTM,BPOS,HKLD,SWOB,SPPA,MFIA,RPM</mnemonicList>
      <unitList>${units}</unitList>
      ${rows.map((r) => `<data>${r}</data>`).join('\n')}
    </logData>
  </log>
</logs>`;

describe('WITSML 1.4.1.1 parser', () => {
    it('converts a metric log into oilfield units', () => {
        const { payload, skippedRows } = parseWitsmlXmlToTelemetry(metricXml, opts);
        const p = payload.telemetry[0];
        assert.equal(Math.round(p.hole_depth_ft), 10000); // 3048 m
        assert.equal(Math.round(p.spp_psi), 2850); // 19,650 kPa
        assert.equal(Math.round(p.flow_in_gpm), 400); // 1514 L/min
        assert.equal(Math.round(p.hook_load_klbs), 240); // 1067.6 kN
        assert.equal(Math.round(p.wob_klbs), 18); // 80.1 kN
        assert.equal(Math.round(p.pit_volume_bbl), 620); // 98.6 m3
        assert.equal(Number(p.ecd_ppg.toFixed(2)), 11.52); // 1.38 g/cm3
        assert.equal(Math.round(p.torque_klbft), 10); // 13.6 kN.m
        assert.equal(skippedRows, 1, 'row with an empty SWOB value is dropped, not zero-filled');
        assert.equal(payload.metadata.well_id, 'Demo-Well-1');
        assert.equal(payload.metadata.rig_id, 'Rig-7');
        assert.equal(payload.metadata.interval_seconds, 10);
        assert.ok(telemetrySchema.safeParse(payload).success);
    });

    it('a real-style log with ~620 bbl in the pits raises no kick (TVCA is volume)', () => {
        const { payload } = parseWitsmlXmlToTelemetry(metricXml, opts);
        assert.equal(evaluateWellControl(payload, sop()).well_control_status, 'normal');
    });

    it('reads units from unitList in oilfield units', () => {
        const xml = oilfieldXml(['2026-12-14T06:00:00Z,10000,10000,60,240,18,2850,400,125']);
        const { payload } = parseWitsmlXmlToTelemetry(xml, opts);
        assert.equal(payload.telemetry[0].spp_psi, 2850);
    });

    it('rejects a curve without a unit', () => {
        const xml = oilfieldXml(['2026-12-14T06:00:00Z,10000,10000,60,240,18,2850,400,125'], 's,ft,ft,ft,klbf,klbf,,galUS/min,rpm');
        assert.throws(() => parseWitsmlXmlToTelemetry(xml, opts), /SPPA has no unit/);
    });

    it('rejects an unknown unit instead of passing the number through', () => {
        const xml = oilfieldXml(['2026-12-14T06:00:00Z,10000,10000,60,240,18,2850,400,125'], 's,ft,ft,ft,klbf,klbf,furlongs,galUS/min,rpm');
        assert.throws(() => parseWitsmlXmlToTelemetry(xml, opts), /Unsupported unit "furlongs"/);
    });

    it('rejects a log missing core channels', () => {
        const xml = `<logs><log><nameWell>W</nameWell><logData><mnemonicList>TIME,SPPA</mnemonicList><unitList>s,psi</unitList>
            <data>2026-12-14T06:00:00Z,2850</data></logData></log></logs>`;
        assert.throws(() => parseWitsmlXmlToTelemetry(xml, opts), /missing required channels: hole_depth_ft/);
    });

    it('rejects rows without a time instead of stamping them "now"', () => {
        const xml = oilfieldXml([',10000,10000,60,240,18,2850,400,125']);
        assert.throws(() => parseWitsmlXmlToTelemetry(xml, opts), /No complete <data> rows/);
    });

    it('rejects WITSML 2.0 explicitly', () => {
        const xml = '<Log xmlns="http://www.energistics.org/energyml/data/witsmlv2"><Citation/></Log>';
        assert.throws(() => parseWitsmlXmlToTelemetry(xml, opts), /WITSML 2.0/);
    });

    it('rejects non-XML and malformed XML with WitsmlError', () => {
        assert.throws(() => parseWitsmlXmlToTelemetry('hello', opts), WitsmlError);
        assert.throws(() => parseWitsmlXmlToTelemetry('<logs><log>', opts), WitsmlError);
    });
});

describe('Unit conversion factors', () => {
    const cases = [
        ['hole_depth_ft', 'm', 1, 3.2808],
        ['spp_psi', 'kPa', 1000, 145.0377],
        ['spp_psi', 'bar', 1, 14.5038],
        ['flow_in_gpm', 'm3/min', 1, 264.1721],
        ['flow_in_gpm', 'L/min', 1000, 264.1721],
        ['hook_load_klbs', 'kN', 100, 22.4809],
        ['pit_volume_bbl', 'm3', 1, 6.2898],
        ['ecd_ppg', 'g/cm3', 1, 8.3454],
        ['torque_klbft', 'kN.m', 1, 0.7376],
    ];
    for (const [field, unit, input, expected] of cases) {
        it(`${input} ${unit} → ${expected} (${field})`, () => {
            assert.equal(Number(converterFor(field, unit)(input).toFixed(4)), expected);
        });
    }
});
