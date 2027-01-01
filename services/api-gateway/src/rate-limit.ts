import type { Redis } from 'iovalkey';
import type { Logger } from '@bloomonn/observability';

export interface RateDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the window resets. */
  resetSeconds: number;
}

export interface RateLimiter {
  hit(bucket: string, subject: string, limit: number, windowMs: number): Promise<RateDecision>;
}

function decide(count: number, limit: number, ttlMs: number): RateDecision {
  return {
    allowed: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    resetSeconds: Math.max(1, Math.ceil(ttlMs / 1000)),
  };
}

// Fixed window: INCR, set the expiry on the first hit, return count and remaining TTL.
const SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
return {count, ttl}`;

/**
 * Counters in Valkey, shared by every gateway instance in the cell. Keys hold the bucket and a
 * subject (client network, tenant), never a cookie or token.
 */
export class ValkeyRateLimiter implements RateLimiter {
  constructor(
    private readonly valkey: Redis,
    private readonly prefix: string,
  ) {}

  async hit(
    bucket: string,
    subject: string,
    limit: number,
    windowMs: number,
  ): Promise<RateDecision> {
    const window = Math.floor(Date.now() / windowMs);
    const key = `${this.prefix}:${bucket}:${subject}:${window}`;
    const [count, ttl] = (await this.valkey.eval(SCRIPT, 1, key, String(windowMs))) as [
      number,
      number,
    ];
    return decide(count, limit, ttl);
  }
}

/** Per-instance counters. Used only while Valkey is unreachable. */
export class MemoryRateLimiter implements RateLimiter {
  private readonly counters = new Map<string, { count: number; until: number }>();

  async hit(
    bucket: string,
    subject: string,
    limit: number,
    windowMs: number,
  ): Promise<RateDecision> {
    const now = Date.now();
    const key = `${bucket}:${subject}`;
    let entry = this.counters.get(key);
    if (!entry || entry.until <= now) {
      if (this.counters.size > 50_000) {
        for (const [k, v] of this.counters) if (v.until <= now) this.counters.delete(k);
      }
      entry = { count: 0, until: now + windowMs };
      this.counters.set(key, entry);
    }
    entry.count += 1;
    return decide(entry.count, limit, entry.until - now);
  }
}

/**
 * Valkey first; if it fails, per-instance counters so limits still apply (less precisely) and
 * requests are not refused because the counter store is down.
 */
export class ResilientRateLimiter implements RateLimiter {
  private lastWarning = 0;

  constructor(
    private readonly primary: RateLimiter,
    private readonly fallback: RateLimiter,
    private readonly logger: Logger,
  ) {}

  async hit(
    bucket: string,
    subject: string,
    limit: number,
    windowMs: number,
  ): Promise<RateDecision> {
    try {
      return await this.primary.hit(bucket, subject, limit, windowMs);
    } catch (error) {
      if (Date.now() - this.lastWarning > 60_000) {
        this.lastWarning = Date.now();
        this.logger.warn({ err: error }, 'rate limit store unavailable; using local counters');
      }
      return this.fallback.hit(bucket, subject, limit, windowMs);
    }
  }
}
