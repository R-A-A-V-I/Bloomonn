'use client';

import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, type Me } from './api';

type SessionState =
  | { status: 'loading' }
  | { status: 'ready'; me: Me }
  | { status: 'no-tenant' }
  | { status: 'denied'; message: string }
  | { status: 'error'; error: ApiError };

const SessionContext = createContext<{ state: SessionState; reload: () => void } | undefined>(
  undefined,
);

/** Loads the signed-in person for this organisation; sends signed-out people to sign-in. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<Me>('/v1/me', { signal: controller.signal })
      .then((me) => setState({ status: 'ready', me }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (!(error instanceof ApiError)) {
          setState({
            status: 'error',
            error: new ApiError(0, 'UNKNOWN', 'Something went wrong.', undefined),
          });
          return;
        }
        if (error.status === 401) {
          const next = `${pathname}${window.location.search}`;
          router.replace(`/sign-in?next=${encodeURIComponent(next)}`);
        } else if (
          error.status === 400 &&
          error.fieldViolations.some((v) => v.field === 'x-tenant-id')
        ) {
          setState({ status: 'no-tenant' });
        } else if (error.status === 403) {
          setState({ status: 'denied', message: error.message });
        } else {
          setState({ status: 'error', error });
        }
      });
    return () => controller.abort();
  }, [attempt, pathname, router]);

  const reload = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  return <SessionContext.Provider value={{ state, reload }}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}
