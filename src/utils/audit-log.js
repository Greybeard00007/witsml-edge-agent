'use strict';

/**
 * Append-only JSONL audit trail of every decision and every narration outcome,
 * including rejected model text, so narration quality can be reviewed afterwards.
 */

const fs = require('node:fs');
const path = require('node:path');

function createAuditLog({ dir }) {
    const file = path.join(dir, 'decisions-audit.jsonl');
    let ready = false;

    function write(entry) {
        if (!ready) {
            fs.mkdirSync(dir, { recursive: true });
            ready = true;
        }
        fs.appendFile(file, JSON.stringify({ logged_at: new Date().toISOString(), ...entry }) + '\n', (err) => {
            if (err) console.error('[audit] write failed:', err.message);
        });
    }

    return { write, file };
}

module.exports = { createAuditLog };
