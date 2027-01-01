'use client';

import { Alert, Button, Card, Field, StateView } from '@bloomonn/ui';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/page-header';
import { api, ApiError, can } from '@/lib/api';
import { useSession } from '@/lib/session';

const ROLES = [
  {
    key: 'employee',
    name: 'Employee',
    description: 'Sees their own profile. Modules add more as they arrive.',
  },
  {
    key: 'admin',
    name: 'Administrator',
    description: 'Manages members and reads the audit log. Needs a second factor.',
  },
  {
    key: 'owner',
    name: 'Owner',
    description: 'Full control of the organisation. Needs a second factor.',
  },
] as const;

export default function InvitePage() {
  const { state } = useSession();
  const me = state.status === 'ready' ? state.me : undefined;
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<string>('employee');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [sentTo, setSentTo] = useState<string>();

  if (!can(me, 'member:invite')) {
    return (
      <StateView
        state="denied"
        titleAs="h1"
        title="You can't invite people"
        description={
          me?.stepUpRequired
            ? 'Verify with your second factor to use your administrator access.'
            : 'Ask an owner or administrator of this organisation.'
        }
      />
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    setSentTo(undefined);
    try {
      await api('/v1/invitations', {
        method: 'POST',
        body: { email: email.trim(), roleKeys: [role] },
      });
      setSentTo(email.trim());
      setEmail('');
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err
          : new ApiError(0, 'UNKNOWN', 'Something went wrong.', undefined),
      );
    } finally {
      setBusy(false);
    }
  }

  const emailError = error?.fieldViolations.find((v) => v.field === 'email')?.description;

  return (
    <>
      <PageHeader
        title="Invite people"
        description={`People join ${me?.tenant.displayName ?? 'this organisation'} only by invitation. The link in the email works once and expires after 7 days.`}
      />
      <Card className="max-w-xl p-6">
        <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
          <Field
            label="Work email"
            type="email"
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={emailError}
          />
          <fieldset>
            <legend className="text-sm font-semibold text-text">Role</legend>
            <div className="mt-2 flex flex-col gap-2">
              {ROLES.map((option) => (
                <label
                  key={option.key}
                  className="flex cursor-pointer gap-3 rounded-md border border-border p-3 has-checked:border-primary has-checked:bg-surface-muted"
                >
                  <input
                    type="radio"
                    name="role"
                    value={option.key}
                    checked={role === option.key}
                    onChange={() => setRole(option.key)}
                    className="mt-0.5 accent-(--bn-primary)"
                  />
                  <span>
                    <span className="block text-sm font-semibold text-text">{option.name}</span>
                    <span className="block text-xs text-text-muted">{option.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div aria-live="polite">
            {sentTo ? (
              <Alert tone="success" title="Invitation sent">
                {sentTo} will get an email with a link to join.
              </Alert>
            ) : null}
            {error && !emailError ? (
              <Alert tone="danger" title="Could not send the invitation">
                {error.message}
              </Alert>
            ) : null}
          </div>
          <div>
            <Button type="submit" loading={busy} disabled={!email.includes('@')}>
              Send invitation
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
