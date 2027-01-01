import { describe, expect, it } from 'vitest';
import type { OutboxRelay, RelayResult } from './outbox.js';
import { startRelayLoop } from './relay-loop.js';

function fakeRelay(results: (RelayResult | Error)[]) {
  let calls = 0;
  const relay = {
    async runOnce(): Promise<RelayResult> {
      const next = results[Math.min(calls, results.length - 1)];
      calls += 1;
      if (next instanceof Error) throw next;
      return next ?? { published: 0, retried: 0, failed: 0 };
    },
  } as unknown as OutboxRelay;
  return { relay, calls: () => calls };
}

const idle = { published: 0, retried: 0, failed: 0 };

describe('startRelayLoop', () => {
  it('polls again at once while there is work, then waits when idle', async () => {
    const { relay, calls } = fakeRelay([
      { published: 5, retried: 0, failed: 0 },
      { published: 1, retried: 0, failed: 0 },
      idle,
    ]);
    const loop = startRelayLoop(relay, { idleMs: 60_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls()).toBe(3);
    await loop.stop();
  });

  it('keeps running after an error and reports it', async () => {
    const errors: unknown[] = [];
    const { relay, calls } = fakeRelay([new Error('db down'), idle]);
    const loop = startRelayLoop(relay, { idleMs: 5, onError: (error) => errors.push(error) });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await loop.stop();
    expect(errors).toHaveLength(1);
    expect(calls()).toBeGreaterThan(1);
  });

  it('stops promptly while waiting', async () => {
    const { relay } = fakeRelay([idle]);
    const loop = startRelayLoop(relay, { idleMs: 60_000 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const started = Date.now();
    await loop.stop();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
