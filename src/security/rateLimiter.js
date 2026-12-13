'use strict';

/**
 * In-memory sliding-window rate limiter & login brute-force lockout store.
 * Keeps failed attempt tracking strictly server-side so client reload cannot bypass it.
 */
class RateLimiter {
  constructor() {
    this.loginFailures = new Map();
    this.apiHits = new Map();
  }

  _pruneOld(timestamps, windowMs, now) {
    const cutoff = now - windowMs;
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
  }

  checkApiRate(ip, { limit = 180, windowMs = 60_000 } = {}) {
    const key = String(ip || 'unknown');
    const now = Date.now();
    let hits = this.apiHits.get(key);
    if (!hits) {
      hits = [];
      this.apiHits.set(key, hits);
    }
    this._pruneOld(hits, windowMs, now);
    if (hits.length >= limit) {
      const retryAfterSec = Math.max(1, Math.ceil((hits[0] + windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    hits.push(now);
    return { allowed: true, remaining: limit - hits.length };
  }

  checkLoginLockout(key, { maxAttempts = 5, lockoutMs = 60_000 } = {}) {
    const entry = this.loginFailures.get(key);
    if (!entry) return { locked: false, waitSec: 0, attemptsLeft: maxAttempts };
    const now = Date.now();
    if (entry.lockedUntil && now < entry.lockedUntil) {
      return {
        locked: true,
        waitSec: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
        attemptsLeft: 0
      };
    }
    if (entry.lockedUntil && now >= entry.lockedUntil) {
      this.loginFailures.delete(key);
      return { locked: false, waitSec: 0, attemptsLeft: maxAttempts };
    }
    return {
      locked: false,
      waitSec: 0,
      attemptsLeft: Math.max(0, maxAttempts - entry.attempts)
    };
  }

  recordLoginFailure(key, { maxAttempts = 5, lockoutMs = 60_000 } = {}) {
    const now = Date.now();
    const existing = this.loginFailures.get(key) || { attempts: 0, lockedUntil: 0 };
    const attempts = existing.attempts + 1;
    if (attempts >= maxAttempts) {
      const lockedUntil = now + lockoutMs;
      this.loginFailures.set(key, { attempts, lockedUntil });
      return { locked: true, waitSec: Math.ceil(lockoutMs / 1000), attemptsLeft: 0 };
    }
    this.loginFailures.set(key, { attempts, lockedUntil: 0 });
    return { locked: false, waitSec: 0, attemptsLeft: maxAttempts - attempts };
  }

  clearLoginFailures(key) {
    this.loginFailures.delete(key);
  }
}

module.exports = { RateLimiter };
