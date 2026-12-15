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

  /** Give back one counted race (e.g. the visitor's SQL failed validation
   *  after the gate, so no model calls were made and quota must not burn). */
  refund(ip, now = Date.now()) {
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== this.day) return; // counters already reset for a new day
    const entry = this.visitors.get(ip);
    if (entry && entry.count > 0) entry.count -= 1;
    if (this.globalCount > 0) this.globalCount -= 1;
  }
}

function stripPort(entry) {
  const v = entry.trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(v); // [IPv6]:port
  if (bracketed) return bracketed[1];
  const v4 = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/.exec(v); // IPv4[:port] (Azure appends :port)
  if (v4) return v4[1];
  return v;
}

/**
 * Visitor IP for rate limiting. X-Forwarded-For is client-spoofable, so it
 * is honoured only behind a trusted proxy: TRUST_PROXY set, or Azure App
 * Service (WEBSITE_SITE_NAME is injected there). Even then only the LAST
 * entry is trusted — Azure appends the real client IP, so anything a
 * visitor prepends to fake a fresh identity is ignored. Locally the
 * socket address is used and XFF is ignored entirely.
 */
export function clientIp(req, env = process.env) {
  const trustProxy = env.TRUST_PROXY && env.TRUST_PROXY !== '0'
    ? true
    : env.TRUST_PROXY === '0' ? false : Boolean(env.WEBSITE_SITE_NAME);
  if (trustProxy) {
    const forwarded = req.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      const parts = forwarded.split(',').map((p) => p.trim()).filter(Boolean);
      if (parts.length) return stripPort(parts[parts.length - 1]);
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}
