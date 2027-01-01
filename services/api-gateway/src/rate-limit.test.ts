import { describe, expect, it } from 'vitest';
import { createLogger } from '@bloomonn/observability';
import { MemoryRateLimiter, ResilientRateLimiter, type RateLimiter } from './rate-limit.js';

describe('MemoryRateLimiter', () => {
  it('allows up to the limit per window and subject', async () => {
    const limiter = new MemoryRateLimiter();
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await limiter.hit('ip', 'a', 3, 60_000));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results[2]).toMatchObject({ remaining: 0, limit: 3 });
    expect((await limiter.hit('ip', 'b', 3, 60_000)).allowed).toBe(true);
    expect((await limiter.hit('auth', 'a', 3, 60_000)).allowed).toBe(true);
  });

  it('starts a new window once the old one ends', async () => {
    const limiter = new MemoryRateLimiter();
    await limiter.hit('ip', 'a', 1, 20);
    expect((await limiter.hit('ip', 'a', 1, 20)).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await limiter.hit('ip', 'a', 1, 20)).allowed).toBe(true);
  });
});

describe('ResilientRateLimiter', () => {
  it('falls back to local counters when the shared store fails', async () => {
    const broken: RateLimiter = {
      hit: () => Promise.reject(new Error('connection refused')),
    };
    const limiter = new ResilientRateLimiter(
      broken,
      new MemoryRateLimiter(),
      createLogger({ service: 't', level: 'fatal' }),
    );
    expect((await limiter.hit('ip', 'a', 1, 60_000)).allowed).toBe(true);
    expect((await limiter.hit('ip', 'a', 1, 60_000)).allowed).toBe(false);
  });
});
