'use strict';

/**
 * In-memory sliding-window rate limiter & login brute-force lockout store.
 * Keeps failed attempt tracking strictly server-side so client reload cannot bypass it.
 */
class RateLimiter {
  constructor() {
    this.loginFailures = new Map();
    this.apiHits = new Map();
    this._ops = 0;
    this.maxKeys = 5000;
  }

  _pruneOld(timestamps, windowMs, now) {
    const cutoff = now - windowMs;
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
  }

  _sweep(now) {
    for (const [k, hits] of this.apiHits) {
      if (hits.length === 0 || hits[hits.length - 1] <= now - 5 * 60_000) {
        this.apiHits.delete(k);
      }
    }
    for (const [k, entry] of this.loginFailures) {
      const expiredLock = entry.lockedUntil && now >= entry.lockedUntil;
      const staleAttempts = !entry.lockedUntil && (now - (entry.lastAt || 0) > 15 * 60_000);
      if (expiredLock || staleAttempts) {
        this.loginFailures.delete(k);
      }
    }
    // Hard cap safeguard against flood of unique keys
    if (this.apiHits.size > this.maxKeys) {
      const drop = this.apiHits.size - this.maxKeys;
      let i = 0;
      for (const k of this.apiHits.keys()) {
        this.apiHits.delete(k);
        if (++i >= drop) break;
      }
    }
    if (this.loginFailures.size > this.maxKeys) {
      const drop = this.loginFailures.size - this.maxKeys;
      let i = 0;
      for (const k of this.loginFailures.keys()) {
        this.loginFailures.delete(k);
        if (++i >= drop) break;
      }
    }
  }

  checkApiRate(ip, { limit = 180, windowMs = 60_000 } = {}) {
    const key = String(ip || 'unknown');
    const now = Date.now();
    if (++this._ops % 100 === 0) this._sweep(now);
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

  checkLoginLockout(key, { maxAttempts = 5, lockoutMs = 60_000, attemptTtlMs = 15 * 60_000 } = {}) {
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
    if ((entry.lockedUntil && now >= entry.lockedUntil) || (!entry.lockedUntil && now - (entry.lastAt || 0) > attemptTtlMs)) {
      this.loginFailures.delete(key);
      return { locked: false, waitSec: 0, attemptsLeft: maxAttempts };
    }
    return {
      locked: false,
      waitSec: 0,
      attemptsLeft: Math.max(0, maxAttempts - entry.attempts)
    };
  }

  recordLoginFailure(key, { maxAttempts = 5, lockoutMs = 60_000, attemptTtlMs = 15 * 60_000 } = {}) {
    const now = Date.now();
    if (++this._ops % 50 === 0) this._sweep(now);
    let existing = this.loginFailures.get(key);
    if (!existing || (existing.lockedUntil && now >= existing.lockedUntil) || (!existing.lockedUntil && now - (existing.lastAt || 0) > attemptTtlMs)) {
      existing = { attempts: 0, lockedUntil: 0, lastAt: now };
    }
    const attempts = existing.attempts + 1;
    if (attempts >= maxAttempts) {
      const lockedUntil = now + lockoutMs;
      this.loginFailures.set(key, { attempts, lockedUntil, lastAt: now });
      return { locked: true, waitSec: Math.ceil(lockoutMs / 1000), attemptsLeft: 0 };
    }
    this.loginFailures.set(key, { attempts, lockedUntil: 0, lastAt: now });
    return { locked: false, waitSec: 0, attemptsLeft: maxAttempts - attempts };
  }

  clearLoginFailures(key) {
    this.loginFailures.delete(key);
  }
}

module.exports = { RateLimiter };
