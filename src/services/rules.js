'use strict';

/**
 * Deterministic SOP rules. These make every decision the agent records:
 * actual_state, is_ilt and ilt_duration_seconds. No language model is involved.
 *
 * "ILT" here means time spent outside the SOP envelope for the declared operation:
 * a performance flag against the rig's own thresholds, not a contractual lost-time figure.
 */

function mean(points, key) {
    if (points.length === 0) return 0;
    return points.reduce((sum, p) => sum + Number(p[key] ?? 0), 0) / points.length;
}

const round2 = (n) => Number(n.toFixed(2));

/**
 * Duration the samples actually cover: first to last sample, plus one sample interval,
 * never longer than the declared window. Seconds.
 */
function sampleSpanSeconds(data) {
    const points = data.telemetry;
    const interval = Number(data.metadata.interval_seconds) || 1;
    const first = Date.parse(points[0].timestamp);
    const last = Date.parse(points[points.length - 1].timestamp);
    const windowSec = (Date.parse(data.metadata.window_end) - Date.parse(data.metadata.window_start)) / 1000;
    const span = (last - first) / 1000 + interval;
    return Math.round(Math.max(0, Math.min(span, windowSec)));
}

/** A rule check: measured value against a minimum. */
function minimumCheck(name, unit, value, minimum) {
    const ok = value >= minimum;
    return {
        name,
        kind: 'min',
        unit,
        value: round2(value),
        threshold: minimum,
        ok,
        text: `${name} ${round2(value)} ${unit} is ${ok ? '≥' : '<'} minimum ${minimum} ${unit}`,
    };
}

function evaluateSopRules(data, sop) {
    const points = data.telemetry;
    const op = data.metadata.active_operation;
    const spanSec = sampleSpanSeconds(data);
    const avgWob = mean(points, 'wob_klbs');
    const avgRpm = mean(points, 'rpm');
    const avgFlow = mean(points, 'flow_in_gpm');

    let checks = [];
    let isIlt = false;
    let iltSeconds = 0;
    let actualState = op;

    if (op === 'drilling') {
        checks = [
            minimumCheck('WOB', 'klbs', avgWob, sop.min_wob),
            minimumCheck('RPM', 'rpm', avgRpm, sop.min_rpm),
            minimumCheck('Flow', 'gpm', avgFlow, sop.min_flow),
        ];
        isIlt = checks.some((c) => !c.ok);
        iltSeconds = isIlt ? spanSec : 0;
        actualState = isIlt ? 'drilling_below_sop' : 'drilling';
    } else if (op === 'circulating') {
        checks = [minimumCheck('Flow', 'gpm', avgFlow, sop.min_flow)];
        isIlt = !checks[0].ok;
        iltSeconds = isIlt ? spanSec : 0;
        actualState = isIlt ? 'circulating_below_sop' : 'circulating';
    } else if (op === 'connection') {
        const over = spanSec > sop.max_conn_time;
        checks = [
            {
                name: 'Connection time',
                kind: 'max',
                unit: 's',
                value: spanSec,
                threshold: sop.max_conn_time,
                ok: !over,
                text: `Connection time ${spanSec} s is ${over ? '>' : '≤'} maximum ${sop.max_conn_time} s`,
            },
        ];
        isIlt = over;
        iltSeconds = over ? spanSec - sop.max_conn_time : 0;
        actualState = over ? 'slow_connection' : 'connection';
    }

    const summary =
        checks.length > 0
            ? `${checks.map((c) => c.text).join('; ')}.`
            : `Operation ${op}: no SOP time rule applies (WOB ${round2(avgWob)} klbs, RPM ${round2(avgRpm)}, flow ${round2(avgFlow)} gpm).`;

    return {
        declared_op: op,
        actual_state: actualState,
        is_ilt: isIlt,
        ilt_duration_seconds: iltSeconds,
        sample_span_seconds: spanSec,
        averages: { wob_klbs: round2(avgWob), rpm: round2(avgRpm), flow_in_gpm: round2(avgFlow) },
        checks,
        justification: summary,
    };
}

module.exports = { evaluateSopRules, sampleSpanSeconds, mean };
