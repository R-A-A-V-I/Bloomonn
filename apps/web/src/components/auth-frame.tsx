import { Logo } from '@bloomonn/ui';
import type { ReactNode } from 'react';

/** Sign-in and verification layout: a brand panel (the one gradient moment) beside the form. */
export function AuthFrame({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <aside
        className="relative hidden overflow-hidden bg-navy p-12 text-white lg:flex lg:flex-col lg:justify-between"
        aria-hidden
      >
        <div className="absolute -right-24 -bottom-24 size-96 rounded-full opacity-90 blur-3xl [background:var(--bn-gradient-brand)]" />
        <p className="relative text-xs font-semibold tracking-[0.2em] text-white/70 uppercase">
          Bloomonn
        </p>
        <p className="relative max-w-sm text-4xl leading-tight font-bold">People grow here.</p>
      </aside>
      <main className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <Logo assetBase="/brand" className="mb-10 h-8" />
          <h1 className="text-2xl font-bold text-text">{title}</h1>
          {subtitle ? <p className="mt-2 text-sm text-text-muted">{subtitle}</p> : null}
          <div className="mt-8">{children}</div>
        </div>
      </main>
    </div>
  );
}
