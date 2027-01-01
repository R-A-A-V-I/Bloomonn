'use client';

import { Button, Card, Logo, StateView } from '@bloomonn/ui';
import { ArrowRight, Building2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError, type TenantSummary } from '@/lib/api';

type State =
  | { status: 'loading' }
  | { status: 'ready'; tenants: TenantSummary[] }
  | { status: 'error'; message: string };

export default function OrganisationsPage() {
  const router = useRouter();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    api<{ tenants: TenantSummary[] }>('/v1/me/tenants')
      .then((reply) => setState({ status: 'ready', tenants: reply.tenants }))
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401)
          router.replace('/sign-in?next=%2Forganisations');
        else
          setState({
            status: 'error',
            message: err instanceof ApiError ? err.message : 'Something went wrong.',
          });
      });
  }, [attempt, router]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col px-6 py-16">
      <Logo assetBase="/brand" className="mb-10 h-8" />
      <h1 className="text-2xl font-bold text-text">Your organisations</h1>
      <p className="mt-2 text-sm text-text-muted">
        Each organisation has its own address and its own data.
      </p>
      <div className="mt-8">
        {state.status === 'loading' ? (
          <StateView state="loading" title="Loading your organisations" />
        ) : state.status === 'error' ? (
          <StateView
            state="error"
            title="Could not load your organisations"
            description={state.message}
            action={<Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
          />
        ) : state.tenants.length === 0 ? (
          <StateView
            state="empty"
            title="You're not in an organisation yet"
            description="Bloomonn accounts join organisations by invitation. Ask your HR team or administrator to invite you."
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {state.tenants.map((tenant) => (
              <li key={tenant.tenantId}>
                <Card className="p-0 transition-shadow hover:shadow-md">
                  <a href={tenant.url} className="flex items-center gap-4 p-4">
                    <span className="flex size-10 items-center justify-center rounded-md bg-navy text-white">
                      <Building2 aria-hidden className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-text">
                        {tenant.displayName}
                      </span>
                      <span className="block truncate text-xs text-text-muted">
                        {new URL(tenant.url).host}
                      </span>
                    </span>
                    <ArrowRight aria-hidden className="size-4 text-text-subtle" />
                  </a>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
