'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';

export function toApiError(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : new ApiError(0, 'UNKNOWN', 'Something went wrong. Try again.', undefined);
}

export type Resource<T> = {
  reload: () => void;
  /** Replaces what is shown, for example with the reply to a change. */
  set: (data: T) => void;
} & ({ status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: ApiError });

/**
 * Loads one API resource. Later reloads keep the current data on screen. With `pollMs`, loads again
 * after that delay for as long as the function returns one.
 */
export function useResource<T>(
  path: string | undefined,
  pollMs?: (data: T) => number | undefined,
): Resource<T> {
  const [state, setState] = useState<{ path?: string | undefined; data?: T; error?: ApiError }>({});
  const [attempt, setAttempt] = useState(0);
  const poll = useRef(pollMs);
  poll.current = pollMs;

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    api<T>(path, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setState({ path, data });
        const delay = poll.current?.(data);
        if (delay) timer = setTimeout(() => setAttempt((n) => n + 1), delay);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ path, error: toApiError(error) });
      });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const set = useCallback((data: T) => setState({ path, data }), [path]);
  if (!path || state.path !== path) return { status: 'loading', reload, set };
  if (state.error) return { status: 'error', error: state.error, reload, set };
  return { status: 'ready', data: state.data as T, reload, set };
}

/** A paged list that grows with "Load more". */
export function usePages<T>(path: string, key: string) {
  const [state, setState] = useState<{
    path?: string;
    items: T[];
    next: string | null;
    error?: ApiError;
  }>({ items: [], next: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const load = useCallback(
    async (token?: string, signal?: AbortSignal) => {
      const url = token
        ? `${path}${path.includes('?') ? '&' : '?'}pageToken=${encodeURIComponent(token)}`
        : path;
      const reply = await api<Record<string, unknown>>(url, signal ? { signal } : {});
      return { items: reply[key] as T[], next: reply['nextPageToken'] as string | null };
    },
    [path, key],
  );

  useEffect(() => {
    const controller = new AbortController();
    load(undefined, controller.signal)
      .then((page) => !controller.signal.aborted && setState({ path, ...page }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setState({ path, items: [], next: null, error: toApiError(error) });
      });
    return () => controller.abort();
  }, [load, path, attempt]);

  async function loadMore() {
    if (!state.next) return;
    setLoadingMore(true);
    try {
      const page = await load(state.next);
      setState((current) => ({
        path,
        items: [...current.items, ...page.items],
        next: page.next,
      }));
    } catch (error) {
      setState((current) => ({ ...current, error: toApiError(error) }));
    } finally {
      setLoadingMore(false);
    }
  }

  return {
    status:
      state.path !== path
        ? ('loading' as const)
        : state.error && state.items.length === 0
          ? ('error' as const)
          : ('ready' as const),
    items: state.items,
    error: state.error,
    hasMore: state.next !== null,
    loadingMore,
    loadMore: () => void loadMore(),
    reload: () => setAttempt((n) => n + 1),
  };
}

/** Runs one change at a time and keeps its error for the form. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const run = useCallback(async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      return true;
    } catch (failure) {
      setError(toApiError(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  const clear = useCallback(() => setError(undefined), []);
  return { busy, error, run, clear };
}
