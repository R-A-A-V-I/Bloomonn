'use client';

import { Button, StateView } from '@bloomonn/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { AuthFrame } from '@/components/auth-frame';
import { api, ApiError } from '@/lib/api';
import { getAuthSession } from '@/lib/auth-session';

type State = { status: 'working' } | { status: 'failed'; title: string; message: string };

function Accept() {
  const router = useRouter();
  const token = useSearchParams().get('token') ?? '';
  const [state, setState] = useState<State>({ status: 'working' });
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) {
      setState({
        status: 'failed',
        title: 'This link is not complete',
        message: 'Open the link from the invitation email again, or copy the whole address.',
      });
      return;
    }
    (async () => {
      const current = await getAuthSession();
      if (!current) {
        const here = `/invitations/accept?token=${encodeURIComponent(token)}`;
        router.replace(`/sign-in?next=${encodeURIComponent(here)}`);
        return;
      }
      await api('/v1/invitations/accept', { method: 'POST', body: { token } });
      router.replace('/');
    })().catch((err: unknown) => {
      const status = err instanceof ApiError ? err.status : 0;
      setState({
        status: 'failed',
        title:
          status === 403 ? 'This invitation is for someone else' : 'This invitation can’t be used',
        message:
          status === 403
            ? 'Sign in with the email address the invitation was sent to.'
            : 'It may have expired or already been used. Ask the person who invited you to send a new one.',
      });
    });
  }, [router, token]);

  if (state.status === 'working')
    return (
      <StateView
        state="loading"
        title="Accepting your invitation"
        titleAs="h1"
        className="min-h-dvh"
      />
    );
  return (
    <AuthFrame title={state.title} subtitle={state.message}>
      <Button
        variant="secondary"
        size="lg"
        className="w-full"
        onClick={async () => {
          await api('/v1/auth/sign-out', { method: 'POST', body: {} }).catch(() => undefined);
          router.replace(
            `/sign-in?next=${encodeURIComponent(`/invitations/accept?token=${encodeURIComponent(token)}`)}`,
          );
        }}
      >
        Sign in with a different email
      </Button>
    </AuthFrame>
  );
}

export default function AcceptInvitationPage() {
  return (
    <Suspense>
      <Accept />
    </Suspense>
  );
}
