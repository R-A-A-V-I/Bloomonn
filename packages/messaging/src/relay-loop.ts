import type { OutboxRelay, RelayResult } from './outbox.js';

export interface RelayLoopOptions {
  /** Pause between polls when the outbox was empty. Default 500 ms. */
  idleMs?: number;
  onResult?: (result: RelayResult) => void;
  onError?: (error: unknown) => void;
}

/**
 * Runs the outbox relay until stopped: polls again at once while there is work, waits `idleMs`
 * when there is none, and keeps going after errors (reported through `onError`).
 */
export function startRelayLoop(relay: OutboxRelay, options: RelayLoopOptions = {}) {
  const idleMs = options.idleMs ?? 500;
  let stopped = false;
  let wake: (() => void) | undefined;
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  const done = (async () => {
    while (!stopped) {
      try {
        const result = await relay.runOnce();
        options.onResult?.(result);
        if (result.published + result.retried + result.failed === 0) await pause(idleMs);
      } catch (error) {
        options.onError?.(error);
        await pause(idleMs * 4);
      }
    }
  })();
  return {
    async stop(): Promise<void> {
      stopped = true;
      wake?.();
      await done;
    },
  };
}
