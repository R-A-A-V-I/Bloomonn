/** Runs `tick` until stopped: again at once while it reports work, otherwise after `idleMs`. */
export function startWorker(
  tick: () => Promise<boolean>,
  options: { idleMs: number; onError: (error: unknown) => void },
) {
  let stopped = false;
  let wake: (() => void) | undefined;
  const pause = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, options.idleMs);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  const done = (async () => {
    while (!stopped) {
      let busy = false;
      try {
        busy = await tick();
      } catch (error) {
        options.onError(error);
      }
      if (!busy && !stopped) await pause();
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
