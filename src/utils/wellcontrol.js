'use strict';

/**
 * Well control surveillance flags: kick indicators, losses, SPP trend (washout / packoff),
 * ECD against a configured limit. These are flags for the driller to check, not a kill
 * calculation. All thresholds come from the rig's SOP profile.
 *
 * Pit volume is trended, never averaged:
 *   - with pit_volume_bbl (e.g. WITSML TVCA): gain = max − first, loss = first − min
 *   - with pit_gain_bbl (gain against a reference): gain = max, loss = −min
 *
 * SPP is compared with the same rig's previous window at a similar flow rate (±10 %),
 * because an absolute SPP limit means nothing without that well's baseline.
 */

const SIMILAR_FLOW_FRACTION = 0.1;
const MIN_FLOW_FOR_SPP_TREND_GPM = 100;

function createWellControlState() {
    return new Map();
}

function mean(points, key) {
    return points.reduce((s, p) => s + Number(p[key] ?? 0), 0) / points.length;
}

const round2 = (n) => Number(n.toFixed(2));

function pitExcursion(points) {
    const volumes = points.map((p) => p.pit_volume_bbl).filter((v) => v !== undefined);
    if (volumes.length >= 2) {
        return {
            source: 'pit_volume_bbl',
            gain: Math.max(...volumes) - volumes[0],
            loss: volumes[0] - Math.min(...volumes),
        };
    }
    const gains = points.map((p) => p.pit_gain_bbl).filter((v) => v !== undefined);
    if (gains.length > 0) {
        return { source: 'pit_gain_bbl', gain: Math.max(0, ...gains), loss: Math.max(0, -Math.min(...gains)) };
    }
    return { source: null, gain: 0, loss: 0 };
}

function evaluateWellControl(data, sop, state = createWellControlState()) {
    const points = data.telemetry;
    const rigId = data.metadata.rig_id;
    const flowIn = mean(points, 'flow_in_gpm');
    const hasFlowOut = points.some((p) => p.flow_out_gpm !== undefined);
    const flowOut = hasFlowOut ? mean(points, 'flow_out_gpm') : null;
    const deltaFlow = hasFlowOut ? flowOut - flowIn : null;
    const pit = pitExcursion(points);
    const maxGas = Math.max(0, ...points.map((p) => Number(p.gas_units ?? 0)));
    const hasEcd = points.some((p) => p.ecd_ppg !== undefined);
    const maxEcd = hasEcd ? Math.max(...points.map((p) => Number(p.ecd_ppg ?? 0))) : null;
    const spp = mean(points, 'spp_psi');

    const kick = [];
    const loss = [];
    const warnings = [];

    if (hasFlowOut && flowIn < 10 && flowOut >= 15) {
        kick.push(`Flow with pumps off: out ${round2(flowOut)} gpm, in ${round2(flowIn)} gpm`);
    }
    if (deltaFlow !== null && deltaFlow >= sop.kick_flow_delta_gpm) {
        kick.push(`Flow out exceeds flow in by ${round2(deltaFlow)} gpm (limit ${sop.kick_flow_delta_gpm})`);
    }
    if (pit.gain >= sop.pit_alarm_bbl) {
        kick.push(`Pit gain ${round2(pit.gain)} bbl in window (alarm ${sop.pit_alarm_bbl} bbl)`);
    }
    if (maxGas >= sop.gas_alarm_units && deltaFlow !== null && deltaFlow >= 10) {
        kick.push(`Gas ${maxGas} units with flow out above flow in`);
    }
    if (deltaFlow !== null && deltaFlow <= -sop.kick_flow_delta_gpm) {
        loss.push(`Flow in exceeds flow out by ${round2(-deltaFlow)} gpm (limit ${sop.kick_flow_delta_gpm})`);
    }
    if (pit.loss >= sop.pit_alarm_bbl) {
        loss.push(`Pit loss ${round2(pit.loss)} bbl in window (alarm ${sop.pit_alarm_bbl} bbl)`);
    }

    let sppTrend = null;
    if (flowIn >= MIN_FLOW_FOR_SPP_TREND_GPM && spp > 0) {
        const previous = state.get(rigId);
        if (previous && Math.abs(flowIn - previous.flow) <= previous.flow * SIMILAR_FLOW_FRACTION) {
            const changePct = ((spp - previous.spp) / previous.spp) * 100;
            sppTrend = { previous_spp_psi: round2(previous.spp), change_pct: round2(changePct) };
            if (changePct <= -sop.washout_spp_drop_pct) {
                warnings.push({ status: 'washout_risk', reason: `SPP fell ${round2(-changePct)} % at similar flow` });
            } else if (changePct >= sop.packoff_spp_rise_pct) {
                warnings.push({ status: 'packoff_risk', reason: `SPP rose ${round2(changePct)} % at similar flow` });
            }
        }
        state.set(rigId, { spp, flow: flowIn });
    }
    if (sop.max_ecd_ppg !== null && maxEcd !== null && maxEcd >= sop.max_ecd_ppg) {
        warnings.push({ status: 'ecd_limit', reason: `ECD ${round2(maxEcd)} ppg at or above limit ${sop.max_ecd_ppg} ppg` });
    }

    let status = 'normal';
    let severity = 'normal';
    let reasons = [];
    if (kick.length > 0) {
        status = 'kick_warning';
        severity = 'critical';
        reasons = kick;
    } else if (loss.length > 0) {
        status = 'lost_circulation';
        severity = 'critical';
        reasons = loss;
    } else if (warnings.length > 0) {
        status = warnings[0].status;
        severity = 'warning';
        reasons = warnings.map((w) => w.reason);
    }

    return {
        well_control_status: status,
        severity,
        is_well_control_event: severity === 'critical',
        differential_flow_gpm: deltaFlow === null ? null : round2(deltaFlow),
        pit_gain_bbl: round2(pit.gain),
        pit_loss_bbl: round2(pit.loss),
        pit_source: pit.source,
        max_gas_units: maxGas,
        max_ecd_ppg: maxEcd,
        spp_trend: sppTrend,
        diagnostic_summary: reasons.length > 0 ? reasons.join('; ') : 'No well control flags.',
    };
}

module.exports = { evaluateWellControl, createWellControlState };
