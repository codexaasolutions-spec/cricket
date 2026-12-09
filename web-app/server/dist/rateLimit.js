// Fixed-window rate limiter keyed by client address.
export class RateLimiter {
    limit;
    windowMs;
    hits = new Map();
    constructor(limit, windowMs) {
        this.limit = limit;
        this.windowMs = windowMs;
    }
    allow(key, now = Date.now()) {
        const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
        if (arr.length >= this.limit) {
            this.hits.set(key, arr);
            return false;
        }
        arr.push(now);
        this.hits.set(key, arr);
        if (this.hits.size > 50_000)
            this.gc(now);
        return true;
    }
    gc(now) {
        for (const [k, v] of this.hits)
            if (v.every((t) => now - t >= this.windowMs))
                this.hits.delete(k);
    }
}
//# sourceMappingURL=rateLimit.js.map