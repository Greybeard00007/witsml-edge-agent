'use strict';

const { z } = require('zod');
const { OPERATIONS, MAX_WINDOW_SECONDS, MAX_SAMPLES_PER_WINDOW } = require('./config');

/** Rig and well identifiers: letters, digits, dot, dash, underscore; 1-50 chars. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/;
const idSchema = z.string().regex(ID_PATTERN, 'must be 1-50 characters of A-Z, a-z, 0-9, . _ -');

const isoDateTime = z.iso.datetime({ offset: true });

const range = (min, max) => z.number().finite().min(min).max(max);

/** One telemetry sample, in oilfield units. Ranges reject physically impossible values. */
const sampleSchema = z.object({
    timestamp: isoDateTime,
    hole_depth_ft: range(0, 50000),
    bit_depth_ft: range(0, 50000),
    block_pos_ft: range(-20, 250),
    hook_load_klbs: range(0, 3000),
    wob_klbs: range(-50, 200),
    spp_psi: range(0, 20000),
    flow_in_gpm: range(0, 5000),
    rpm: range(0, 400),
    flow_out_gpm: range(0, 5000).optional(),
    pit_gain_bbl: range(-2000, 2000).optional(),
    pit_volume_bbl: range(0, 20000).optional(),
    gas_units: range(0, 100000).optional(),
    ecd_ppg: range(5, 25).optional(),
    torque_klbft: range(0, 200).optional(),
});

const telemetrySchema = z
    .object({
        metadata: z.object({
            well_id: idSchema,
            rig_id: idSchema,
            window_start: isoDateTime,
            window_end: isoDateTime,
            interval_seconds: z.number().int().min(1).max(3600),
            active_operation: z.enum(OPERATIONS),
        }),
        telemetry: z.array(sampleSchema).min(1).max(MAX_SAMPLES_PER_WINDOW),
    })
    .superRefine((data, ctx) => {
        const start = Date.parse(data.metadata.window_start);
        const end = Date.parse(data.metadata.window_end);
        if (!(end > start)) {
            ctx.addIssue({ code: 'custom', path: ['metadata', 'window_end'], message: 'window_end must be after window_start' });
            return;
        }
        if ((end - start) / 1000 > MAX_WINDOW_SECONDS) {
            ctx.addIssue({
                code: 'custom',
                path: ['metadata', 'window_end'],
                message: `window may span at most ${MAX_WINDOW_SECONDS} s`,
            });
        }
        const slackMs = data.metadata.interval_seconds * 1000;
        let previous = -Infinity;
        data.telemetry.forEach((sample, i) => {
            const t = Date.parse(sample.timestamp);
            if (t < start - slackMs || t > end + slackMs) {
                ctx.addIssue({ code: 'custom', path: ['telemetry', i, 'timestamp'], message: 'sample lies outside the window' });
            }
            if (t < previous) {
                ctx.addIssue({ code: 'custom', path: ['telemetry', i, 'timestamp'], message: 'samples must be in time order' });
            }
            previous = t;
        });
    });

/** SOP update. Every field is optional; whatever is given must be in range. */
const sopUpdateSchema = z
    .object({
        rig_id: idSchema.optional(),
        min_wob: range(0, 100),
        min_rpm: range(0, 400),
        min_flow: range(0, 3000),
        max_conn_time: z.number().int().min(10).max(7200),
        rig_day_rate_usd: range(0, 2000000),
        bit_size_in: range(2, 36),
        bit_friction_coeff: range(0.05, 2),
        mse_rise_ratio: range(1.05, 10),
        max_trip_speed_fpm: range(5, 1000),
        kick_flow_delta_gpm: range(1, 1000),
        pit_alarm_bbl: range(0.5, 200),
        gas_alarm_units: range(1, 100000),
        washout_spp_drop_pct: range(1, 90),
        packoff_spp_rise_pct: range(1, 300),
        max_ecd_ppg: range(5, 25).nullable(),
    })
    .partial()
    .strict();

function formatIssues(error) {
    return error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
}

module.exports = { ID_PATTERN, idSchema, sampleSchema, telemetrySchema, sopUpdateSchema, formatIssues };
