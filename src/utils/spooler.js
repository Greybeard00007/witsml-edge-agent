'use strict';

/**
 * Store-and-forward spool for writes that fail while the database is unreachable.
 *
 * - Records keep their original window timestamps (they are inside the payload),
 *   so replay puts them in the right place in the time series.
 * - The spool is capped; when full, the oldest record is dropped and counted.
 * - A record that fails `maxAttempts` replays in a row is moved to a dead-letter file
 *   instead of blocking the spool forever (e.g. a row the database will always reject).
 */

const fs = require('node:fs');
const path = require('node:path');

function readJsonl(file) {
    if (!fs.existsSync(file)) return [];
    return fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => {
            try {
                return JSON.parse(line);
            } catch {
                return null;
            }
        })
        .filter(Boolean);
}

function createSpooler({ dir, maxRecords = 1000, maxAttempts = 5, metrics } = {}) {
    const spoolFile = path.join(dir, 'edge-spool.jsonl');
    const deadFile = path.join(dir, 'edge-spool.dead.jsonl');
    let queue = readJsonl(spoolFile);
    let flushing = false;
    let dropped = 0;
    let deadLettered = 0;

    function persist() {
        fs.mkdirSync(dir, { recursive: true });
        if (queue.length === 0) {
            fs.rmSync(spoolFile, { force: true });
        } else {
            fs.writeFileSync(spoolFile, queue.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
        }
        metrics?.spoolPending.set(queue.length);
    }

    function enqueue(type, data) {
        queue.push({ type, spooled_at: new Date().toISOString(), attempts: 0, data });
        while (queue.length > maxRecords) {
            queue.shift();
            dropped += 1;
        }
        persist();
    }

    /** handlers: { batch: async (data) => {}, decision: async (data) => {} } */
    async function flush(handlers) {
        if (flushing || queue.length === 0) return { flushed: 0, remaining: queue.length };
        flushing = true;
        let flushed = 0;
        const remaining = [];
        try {
            for (const record of queue) {
                const handler = handlers[record.type];
                if (!handler) {
                    remaining.push(record);
                    continue;
                }
                try {
                    await handler(record.data);
                    flushed += 1;
                } catch (err) {
                    record.attempts = (record.attempts || 0) + 1;
                    record.last_error = err.message;
                    if (record.attempts >= maxAttempts) {
                        fs.mkdirSync(dir, { recursive: true });
                        fs.appendFileSync(deadFile, JSON.stringify(record) + '\n', 'utf8');
                        deadLettered += 1;
                    } else {
                        remaining.push(record);
                    }
                }
            }
            queue = remaining;
            persist();
        } finally {
            flushing = false;
        }
        return { flushed, remaining: queue.length };
    }

    function status() {
        return {
            pending_count: queue.length,
            dropped_count: dropped,
            dead_lettered_count: deadLettered,
            spool_file: spoolFile,
        };
    }

    function clear() {
        queue = [];
        persist();
    }

    metrics?.spoolPending.set(queue.length);
    return { enqueue, flush, status, clear };
}

module.exports = { createSpooler };
