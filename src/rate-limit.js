/**
 * Fixed-window per-visitor rate limiter + global daily cap.
 * Replaces the old "50 races total until restart" cap, which one visitor
 * could exhaust for everyone. Defaults are env-tunable in server.js.
 */
export class RateLimiter {
  constructor({ perVisitorLimit = 6, windowMs = 10 * 60_000, globalDailyLimit = 200 } = {}) {
    this.perVisitorLimit = perVisitorLimit;
    this.windowMs = windowMs;
    this.globalDailyLimit = globalDailyLimit;
    this.visitors = new Map(); // ip -> { windowStart, count }
    this.day = new Date().toISOString().slice(0, 10);
    this.globalCount = 0;
  }

  /** Returns { ok } or { ok:false, reason, retryAfterSec }. Counts only on ok. */
  check(ip, now = Date.now()) {
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== this.day) { this.day = today; this.globalCount = 0; }
    if (this.globalCount >= this.globalDailyLimit) {
      return { ok: false, reason: 'daily race cap reached, try tomorrow', retryAfterSec: 3600 };
    }
    let entry = this.visitors.get(ip);
    if (!entry || now - entry.windowStart >= this.windowMs) {
      entry = { windowStart: now, count: 0 };
      this.visitors.set(ip, entry);
    }
    if (entry.count >= this.perVisitorLimit) {
      return {
        ok: false,
        reason: `rate limit: ${this.perVisitorLimit} races per ${Math.round(this.windowMs / 60000)} minutes per visitor`,
        retryAfterSec: Math.max(1, Math.ceil((entry.windowStart + this.windowMs - now) / 1000)),
      };
    }
    entry.count += 1;
    this.globalCount += 1;
    // Opportunistic cleanup so the map cannot grow unbounded.
    if (this.visitors.size > 5000) {
      for (const [key, value] of this.visitors) {
        if (now - value.windowStart >= this.windowMs) this.visitors.delete(key);
      }
    }
    return { ok: true, remaining: this.perVisitorLimit - entry.count };
  }
}

export function clientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}
