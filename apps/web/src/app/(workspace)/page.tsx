'use client';

import { Badge, Button, Card } from '@bloomonn/ui';
import { KeyRound, ShieldCheck, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { PageHeader } from '@/components/page-header';
import { useSession } from '@/lib/session';

const ROLE_NAMES: Record<string, string> = {
  owner: 'Owner',
  admin: 'Administrator',
  employee: 'Employee',
};
const METHOD_NAMES: Record<string, string> = {
  otp: 'email code',
  totp: 'authenticator app',
  passkey: 'passkey',
  backup_code: 'backup code',
  sso: 'single sign-on',
};

function greeting(date: Date): string {
  const hour = date.getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

export default function HomePage() {
  const { state } = useSession();
  if (state.status !== 'ready') return null;
  const { me } = state;
  const firstName = me.user.name.split(' ')[0] || me.user.name;

  return (
    <>
      <PageHeader
        title={`${greeting(new Date())}, ${firstName}`}
        description={`You're signed in to ${me.tenant.displayName}.`}
      />
      <div className="grid gap-6 md:grid-cols-2">
        <Card className="p-6">
          <h2 className="text-md font-semibold text-text">Your access</h2>
          <p className="mt-1 text-sm text-text-muted">Roles given to you in this organisation.</p>
          <ul className="mt-4 flex flex-wrap gap-2">
            {me.roleKeys.length > 0 ? (
              me.roleKeys.map((key) => (
                <li key={key}>
                  <Badge tone="info">{ROLE_NAMES[key] ?? key}</Badge>
                </li>
              ))
            ) : (
              <li className="text-sm text-text-muted">
                {me.stepUpRequired ? 'Your roles are paused until you verify.' : 'No roles yet.'}
              </li>
            )}
          </ul>
        </Card>
        <Card className="p-6">
          <div className="flex items-start gap-3">
            {me.session.mfaSatisfied ? (
              <ShieldCheck aria-hidden className="mt-0.5 size-5 text-success-fg" />
            ) : me.stepUpRequired ? (
              <ShieldAlert aria-hidden className="mt-0.5 size-5 text-warning-fg" />
            ) : (
              <KeyRound aria-hidden className="mt-0.5 size-5 text-text-muted" />
            )}
            <div>
              <h2 className="text-md font-semibold text-text">Sign-in security</h2>
              <p className="mt-1 text-sm text-text-muted">
                This session was confirmed with{' '}
                {me.session.amr.map((m) => METHOD_NAMES[m] ?? m).join(' and ') ||
                  'an unknown method'}
                .
              </p>
            </div>
          </div>
          <div className="mt-4">
            {me.session.mfaSatisfied ? (
              <Badge tone="success">Two-step verified</Badge>
            ) : (
              <Button asChild variant={me.stepUpRequired ? 'primary' : 'secondary'} size="sm">
                <Link href="/verify">{me.stepUpRequired ? 'Verify now' : 'Add a second step'}</Link>
              </Button>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}
