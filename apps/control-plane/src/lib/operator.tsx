'use client';

import type { PlatformPermission } from '@bloomonn/contracts/catalogue';
import { useResource, type Resource } from '@bloomonn/web-kit';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, type ReactNode } from 'react';

export interface Operator {
  user: { userId: string; email: string; name: string };
  session: { expiresAt: string; mfaSatisfied: boolean; amr: string[] };
  role: 'admin' | 'billing' | 'support';
  permissions: PlatformPermission[];
  stepUpRequired: boolean;
}

const OperatorContext = createContext<Resource<Operator> | undefined>(undefined);

/** Loads the operator. Sends signed-out people to sign-in, and everyone to the second factor. */
export function OperatorProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const operator = useResource<Operator>('/v1/platform/me');
  const signedOut = operator.status === 'error' && operator.error.status === 401;
  const unverified = operator.status === 'ready' && operator.data.stepUpRequired;

  useEffect(() => {
    if (!signedOut && !unverified) return;
    const next = encodeURIComponent(`${pathname}${window.location.search}`);
    router.replace(`${signedOut ? '/sign-in' : '/verify'}?next=${next}`);
  }, [signedOut, unverified, pathname, router]);

  return <OperatorContext.Provider value={operator}>{children}</OperatorContext.Provider>;
}

export function useOperatorResource(): Resource<Operator> {
  const value = useContext(OperatorContext);
  if (!value) throw new Error('useOperatorResource must be used inside OperatorProvider');
  return value;
}

/** What this operator may do. The API checks again; hiding a button is not security. */
export function useCan(): (permission: PlatformPermission) => boolean {
  const operator = useOperatorResource();
  const held = operator.status === 'ready' ? operator.data.permissions : [];
  return (permission) => held.includes(permission);
}
