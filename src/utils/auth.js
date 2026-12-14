'use strict';

/**
 * API key middleware for write endpoints. Accepts `X-Edge-Key: <key>` or
 * `Authorization: Bearer <key>`. Compares SHA-256 digests in constant time.
 * With no key configured it lets requests through (local demo mode), and the
 * server logs a warning at startup.
 */

const crypto = require('node:crypto');

const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();

function createApiKeyGuard(expectedKey) {
    const expected = expectedKey ? digest(expectedKey) : null;
    return function requireEdgeApiKey(req, res, next) {
        if (!expected) return next();
        const header = req.get('x-edge-key');
        const auth = req.get('authorization') || '';
        const provided = header || (auth.startsWith('Bearer ') ? auth.slice(7).trim() : '');
        if (provided && crypto.timingSafeEqual(digest(provided), expected)) return next();
        return res.status(401).json({ status: 'error', message: 'Unauthorized: valid X-Edge-Key or Bearer token required' });
    };
}

module.exports = { createApiKeyGuard };
