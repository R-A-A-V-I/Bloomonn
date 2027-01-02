'use client';

import {
  Alert,
  Avatar,
  Button,
  cn,
  Logo,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  StateView,
} from '@bloomonn/ui';
import {
  Building2,
  Check,
  ChevronsUpDown,
  LogOut,
  Menu as MenuIcon,
  ShieldCheck,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api, type Me, type TenantSummary } from '@/lib/api';
import { navigationFor } from '@/lib/navigation';
import { useSession } from '@/lib/session';

/** The signed-in frame: navigation, organisation switcher, account menu. */
export function AppShell({ children }: { children: ReactNode }) {
  const { state, reload } = useSession();

  if (state.status === 'loading') {
    return (
      <StateView
        state="loading"
        title="Loading your workspace"
        titleAs="h1"
        className="min-h-dvh"
      />
    );
  }
  if (state.status === 'no-tenant') return <NoOrganisation />;
  if (state.status === 'denied') {
    return (
      <StateView
        state="denied"
        title="You are not a member of this organisation"
        description="Ask an administrator of this organisation to invite you, or open one of your own organisations."
        action={
          <Button asChild variant="secondary">
            <Link href="/organisations">Your organisations</Link>
          </Button>
        }
        titleAs="h1"
        className="min-h-dvh"
      />
    );
  }
  if (state.status === 'error') {
    return (
      <StateView
        state="error"
        title="Bloomonn could not load"
        description={
          <>
            {state.error.message}
            {state.error.correlationId ? (
              <span className="mt-2 block text-xs">Reference: {state.error.correlationId}</span>
            ) : null}
          </>
        }
        action={<Button onClick={reload}>Try again</Button>}
        titleAs="h1"
        className="min-h-dvh"
      />
    );
  }
  return <Frame me={state.me}>{children}</Frame>;
}

function Frame({ me, children }: { me: Me; children: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const sections = navigationFor(me);

  useEffect(() => setOpen(false), [pathname]);

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] print:block">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-surface px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 w-60 flex-col border-r border-border bg-surface lg:sticky lg:top-0 lg:flex lg:h-dvh print:hidden',
          open ? 'flex' : 'hidden',
        )}
      >
        <div className="flex h-14 items-center justify-between px-5">
          <Link href="/" aria-label="Bloomonn home">
            <Logo assetBase="/brand" className="h-6" />
          </Link>
          <Button
            variant="ghost"
            size="sm"
            className="lg:hidden"
            onClick={() => setOpen(false)}
            aria-label="Close menu"
          >
            <X aria-hidden className="size-4" />
          </Button>
        </div>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-2">
          <ul className="flex flex-col gap-0.5">
            {sections.map((section) => {
              const Icon = section.icon;
              const single =
                section.links.length === 1 && section.links[0]?.label === section.label;
              if (single && section.links[0]) {
                return (
                  <li key={section.key}>
                    <NavItem
                      href={section.links[0].href}
                      active={pathname === section.links[0].href}
                    >
                      <Icon aria-hidden className="size-4" />
                      {section.label}
                    </NavItem>
                  </li>
                );
              }
              return (
                <li key={section.key} className="mt-4">
                  <p className="flex items-center gap-2 px-3 pb-1 text-xs font-semibold tracking-wide text-text-subtle uppercase">
                    <Icon aria-hidden className="size-3.5" />
                    {section.label}
                  </p>
                  <ul className="flex flex-col gap-0.5">
                    {section.links.map((link) => (
                      <li key={link.href}>
                        <NavItem href={link.href} active={pathname.startsWith(link.href)} inset>
                          {link.label}
                        </NavItem>
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        </nav>
        <p className="px-5 py-4 text-xs text-text-subtle">People grow here.</p>
      </aside>
      {open ? (
        <div
          className="fixed inset-0 z-30 bg-navy/40 lg:hidden"
          aria-hidden
          onClick={() => setOpen(false)}
        />
      ) : null}

      <div className="flex min-w-0 flex-col">
        <header className="print:hidden sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-border bg-surface/95 px-4 backdrop-blur lg:px-8">
          <Button
            variant="ghost"
            size="sm"
            className="lg:hidden"
            onClick={() => setOpen(true)}
            aria-label="Open menu"
          >
            <MenuIcon aria-hidden className="size-4" />
          </Button>
          <OrganisationSwitcher me={me} />
          <div className="ml-auto">
            <AccountMenu me={me} />
          </div>
        </header>
        {me.stepUpRequired ? (
          <div className="border-b border-warning-border bg-warning-bg px-4 py-2.5 text-sm text-warning-fg lg:px-8">
            <ShieldCheck aria-hidden className="mr-2 inline size-4 align-[-3px]" />
            Your administrator access is paused until you confirm it&apos;s you with a second
            factor.{' '}
            <Link
              href={`/verify?next=${encodeURIComponent(pathname)}`}
              className="font-semibold underline"
            >
              Verify now
            </Link>
          </div>
        ) : null}
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 lg:px-8">
          {children}
        </main>
      </div>
    </div>
  );
}

function NavItem({
  href,
  active,
  inset = false,
  children,
}: {
  href: string;
  active: boolean;
  inset?: boolean;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex h-9 items-center gap-2.5 rounded-md px-3 text-sm font-medium text-text-muted hover:bg-surface-muted hover:text-text',
        inset && 'pl-8',
        active &&
          'bg-surface-muted text-text before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-primary',
      )}
    >
      {children}
    </Link>
  );
}

function OrganisationSwitcher({ me }: { me: Me }) {
  const [tenants, setTenants] = useState<TenantSummary[]>();
  const [failed, setFailed] = useState(false);

  function load() {
    if (tenants) return;
    setFailed(false);
    api<{ tenants: TenantSummary[] }>('/v1/me/tenants')
      .then((reply) => setTenants(reply.tenants))
      .catch(() => setFailed(true));
  }

  return (
    <Menu onOpenChange={(open) => open && load()}>
      <MenuTrigger asChild>
        <button
          type="button"
          className="flex h-9 min-w-0 items-center gap-2 rounded-md px-2 text-sm font-semibold text-text hover:bg-surface-muted"
        >
          <span className="flex size-6 items-center justify-center rounded bg-navy text-white">
            <Building2 aria-hidden className="size-3.5" />
          </span>
          <span className="truncate">{me.tenant.displayName}</span>
          <ChevronsUpDown aria-hidden className="size-3.5 text-text-subtle" />
          <span className="sr-only">Switch organisation</span>
        </button>
      </MenuTrigger>
      <MenuContent align="start" className="w-72">
        <MenuLabel>Your organisations</MenuLabel>
        {failed ? (
          <p className="px-2 py-1.5 text-sm text-danger-fg" role="alert">
            Could not load your organisations.
          </p>
        ) : !tenants ? (
          <p className="px-2 py-1.5 text-sm text-text-muted">Loading…</p>
        ) : (
          tenants.map((tenant) => (
            <MenuItem key={tenant.tenantId} asChild>
              <a
                href={tenant.url}
                aria-current={tenant.tenantId === me.tenant.tenantId ? 'true' : undefined}
              >
                <span className="flex-1 truncate">{tenant.displayName}</span>
                {tenant.tenantId === me.tenant.tenantId ? (
                  <Check aria-label="Current" className="size-4 text-primary" />
                ) : null}
              </a>
            </MenuItem>
          ))
        )}
      </MenuContent>
    </Menu>
  );
}

function AccountMenu({ me }: { me: Me }) {
  const router = useRouter();
  const [error, setError] = useState(false);

  async function signOut() {
    try {
      await api('/v1/auth/sign-out', { method: 'POST', body: {} });
      router.replace('/sign-in');
    } catch {
      setError(true);
    }
  }

  return (
    <>
      {error ? (
        <div className="fixed right-4 bottom-4 z-50 w-80">
          <Alert tone="danger" title="Sign-out failed">
            Try again. If it keeps failing, close the browser to end the session.
          </Alert>
        </div>
      ) : null}
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            className="flex items-center gap-2 rounded-full p-0.5 hover:bg-surface-muted"
          >
            <span aria-hidden>
              <Avatar name={me.user.name} />
            </span>
            <span className="sr-only">Account menu for {me.user.name}</span>
          </button>
        </MenuTrigger>
        <MenuContent align="end" className="w-64">
          <div className="px-2 py-1.5">
            <p className="truncate text-sm font-semibold text-text">{me.user.name}</p>
            <p className="truncate text-xs text-text-muted">{me.user.email}</p>
          </div>
          <MenuSeparator />
          <MenuItem asChild>
            <Link href="/verify">
              <ShieldCheck aria-hidden className="size-4" />
              Sign-in security
            </Link>
          </MenuItem>
          <MenuItem onSelect={() => void signOut()}>
            <LogOut aria-hidden className="size-4" />
            Sign out
          </MenuItem>
        </MenuContent>
      </Menu>
    </>
  );
}

/** On an address with no organisation (the bare domain): pick one of yours. */
function NoOrganisation() {
  const router = useRouter();
  useEffect(() => router.replace('/organisations'), [router]);
  return (
    <StateView
      state="loading"
      title="Finding your organisations"
      titleAs="h1"
      className="min-h-dvh"
    />
  );
}
