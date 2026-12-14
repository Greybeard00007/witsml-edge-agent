'use strict';

/**
 * Fixed-window rate limiter per client IP for ingestion routes.
 * Behind a reverse proxy, set TRUST_PROXY so req.ip is the real client and not the proxy.
 * Stale buckets are pruned so the map can't grow without bound.
 */

const WINDOW_MS = 60000;

function createRateLimiter({ maxPerMinute }) {
    const buckets = new Map();
    const prune = setInterval(() => {
        const now = Date.now();
        for (const [key, bucket] of buckets) {
            if (now - bucket.windowStart >= WINDOW_MS) buckets.delete(key);
        }
    }, WINDOW_MS);
    prune.unref();

    function middleware(req, res, next) {
        const now = Date.now();
        const key = req.ip || 'unknown';
        let bucket = buckets.get(key);
        if (!bucket || now - bucket.windowStart >= WINDOW_MS) {
            bucket = { windowStart: now, count: 0 };
            buckets.set(key, bucket);
        }
        bucket.count += 1;
        res.set('X-RateLimit-Limit', String(maxPerMinute));
        res.set('X-RateLimit-Remaining', String(Math.max(0, maxPerMinute - bucket.count)));
        if (bucket.count > maxPerMinute) {
            return res
                .status(429)
                .json({ status: 'error', message: 'Rate limit exceeded; raise EDGE_RATE_LIMIT_PER_MIN or poll less often.' });
        }
        return next();
    }

    middleware.reset = () => buckets.clear();
    middleware.size = () => buckets.size;
    middleware.stop = () => clearInterval(prune);
    return middleware;
}

module.exports = { createRateLimiter };
