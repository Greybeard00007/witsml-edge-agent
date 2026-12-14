'use strict';

/**
 * Alert dispatch. Called with the deterministic assessment the moment a window is
 * assessed, before any narration, so a well control flag never waits on a language model.
 * Alert text is built from the rules' facts only.
 */

const MAX_RECENT_ALERTS = 50;

function createAlerter({ webhookUrl, minIltSeconds, metrics, fetchImpl = fetch }) {
    const recent = [];

    function list(limit) {
        const n = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), MAX_RECENT_ALERTS);
        return recent.slice(0, n);
    }

    async function dispatch(a) {
        const isWellControl = a.well_control?.is_well_control_event === true;
        if (!isWellControl && (!a.is_ilt || a.ilt_duration_seconds < minIltSeconds)) return null;

        const alert = {
            event: isWellControl ? 'well_control_flag' : 'ilt_detected',
            severity: isWellControl || a.ilt_duration_seconds >= 180 ? 'critical' : 'warning',
            rig_id: a.rig_id,
            well_id: a.well_id,
            declared_op: a.declared_op,
            actual_state: a.actual_state,
            well_control_status: a.well_control_status,
            ilt_duration_seconds: a.ilt_duration_seconds,
            ilt_cost_usd: a.ilt_cost_usd,
            message: isWellControl ? `${a.well_control.diagnostic_summary} | ${a.justification}` : a.justification,
            timestamp: a.timestamp,
            webhook_dispatched: false,
        };

        let outcome = 'logged_local';
        if (webhookUrl) {
            try {
                const res = await fetchImpl(webhookUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        text: `[WITSML ${alert.event}] ${alert.rig_id} (${alert.well_id}): ${alert.message}`,
                        ...alert,
                    }),
                    signal: AbortSignal.timeout(4000),
                });
                alert.webhook_dispatched = res.ok;
                outcome = res.ok ? 'sent' : 'http_error';
            } catch {
                outcome = 'network_error';
            }
        }
        metrics?.alertsTotal.inc({ severity: alert.severity, status: outcome });

        recent.unshift(alert);
        if (recent.length > MAX_RECENT_ALERTS) recent.pop();
        return alert;
    }

    return { dispatch, list };
}

module.exports = { createAlerter };
