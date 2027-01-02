'use client';

import { Button, cn, Logo, StateView } from '@bloomonn/ui';
import { api } from '@bloomonn/web-kit';
import { Building2, Layers, LogOut } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { useOperatorResource, type Operator } from '@/lib/operator';

const LINKS = [
  { href: '/', label: 'Organisations', icon: Building2, also: '/organisations' },
  { href: '/plans', label: 'Plans', icon: Layers, also: '/plans' },
];
const ROLES: Record<Operator['role'], string> = {
  admin: 'Administrator',
  billing: 'Billing',
  support: 'Support',
};

async function signOut(): Promise<void> {
  await api('/v1/auth/sign-out', { method: 'POST', body: {} });
}

/** A navy bar sets the console apart from the customer workspace at a glance. */
export function ConsoleShell({ children }: { children: ReactNode }) {
  const operator = useOperatorResource();
  const pathname = usePathname();
  const router = useRouter();
  const [failed, setFailed] = useState(false);

  function leave() {
    setFailed(false);
    signOut()
      .then(() => router.replace('/sign-in'))
      .catch(() => setFailed(true));
  }

  if (operator.status === 'error' && operator.error.status !== 401) {
    const denied = operator.error.status === 403 || operator.error.status === 404;
    return (
      <StateView
        state={denied ? 'denied' : 'error'}
        titleAs="h1"
        className="min-h-dvh"
        title={denied ? 'This console is for Bloomonn operators' : 'The console could not load'}
        description={
          denied
            ? 'Your account works at your organisation’s own address. If you should have access here, ask a console administrator.'
            : operator.error.message
        }
        action={
          denied ? (
            <Button variant="secondary" onClick={leave}>
              Sign out
            </Button>
          ) : (
            <Button onClick={operator.reload}>Try again</Button>
          )
        }
      />
    );
  }
  // Signed out or not verified yet: the provider is already sending them on.
  if (operator.status !== 'ready' || operator.data.stepUpRequired) {
    return (
      <StateView state="loading" title="Loading the console" titleAs="h1" className="min-h-dvh" />
    );
  }
  const { user, role } = operator.data;
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-surface px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <header className="bg-navy text-white print:hidden">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 lg:px-8">
          <Link href="/" className="flex items-center gap-3" aria-label="Bloomonn console home">
            <span className="rounded-md bg-white px-2 py-1">
              <Logo assetBase="/brand" className="h-5" />
            </span>
            <span className="text-sm font-semibold">Console</span>
          </Link>
          <nav aria-label="Main">
            <ul className="flex gap-1">
              {LINKS.map(({ href, label, icon: Icon, also }) => {
                const active = pathname === href || pathname.startsWith(also);
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-white/85 hover:bg-white/10 hover:text-white focus-visible:outline-white',
                        active && 'bg-white/15 text-white',
                      )}
                    >
                      <Icon aria-hidden className="size-4" />
                      {label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="ml-auto flex items-center gap-4 text-sm">
            <p className="text-right leading-tight">
              <span className="block font-semibold">{user.name}</span>
              <span className="block text-xs text-white/80">{ROLES[role]}</span>
            </p>
            <button
              type="button"
              onClick={leave}
              className="flex h-9 items-center gap-2 rounded-md px-3 font-medium text-white hover:bg-white/10 focus-visible:outline-white"
            >
              <LogOut aria-hidden className="size-4" />
              Sign out
            </button>
          </div>
        </div>
      </header>
      {failed ? (
        <p role="alert" className="bg-danger-bg px-4 py-2 text-sm text-danger-fg lg:px-8">
          Sign-out failed. Try again, or close the browser to end the session.
        </p>
      ) : null}
      <main id="main" className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 lg:px-8">
        {children}
      </main>
    </div>
  );
}
