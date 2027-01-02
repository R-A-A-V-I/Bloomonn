'use client';

import { Alert, Button, Field } from '@bloomonn/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { AuthFrame } from './auth-frame';
import { api, ApiError, safeNext } from './api';

function SignIn({ title, subtitle }: { title: string; subtitle: string }) {
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function sendCode(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api('/v1/auth/email-otp/send-verification-otp', {
        method: 'POST',
        body: { email, type: 'sign-in' },
      });
      setStep('code');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api('/v1/auth/sign-in/email-otp', {
        method: 'POST',
        body: { email, otp: code.trim() },
      });
      // The shell sends people with admin roles on to the second-factor step.
      router.replace(next);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status < 500
          ? 'That code is not right or has expired. Check the latest email, or send a new code.'
          : 'Something went wrong. Try again.',
      );
      setBusy(false);
    }
  }

  return step === 'email' ? (
    <AuthFrame title={title} subtitle={subtitle}>
      <form onSubmit={sendCode} className="flex flex-col gap-5" noValidate>
        <Field
          label="Work email"
          type="email"
          name="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        {error ? (
          <Alert tone="danger" title="Could not send the code">
            {error}
          </Alert>
        ) : null}
        <Button type="submit" size="lg" loading={busy} disabled={!email.includes('@')}>
          Email me a code
        </Button>
      </form>
    </AuthFrame>
  ) : (
    <AuthFrame
      title="Check your email"
      subtitle={
        <>
          If <strong className="text-text">{email}</strong> has a Bloomonn account, a 6-digit code
          is on its way. It expires in 5 minutes.
        </>
      }
    >
      <form onSubmit={verify} className="flex flex-col gap-5" noValidate>
        <Field
          label="Sign-in code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          error={error}
        />
        <Button type="submit" size="lg" loading={busy} disabled={code.length !== 6}>
          Sign in
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setStep('email');
            setCode('');
            setError(undefined);
          }}
        >
          Use a different email
        </Button>
      </form>
    </AuthFrame>
  );
}

/** Sign-in with an emailed code. Accounts are only ever created for people, never by them. */
export function SignInPage({
  title = 'Sign in',
  subtitle = "We'll email you a one-time code. Accounts are created by invitation.",
}: {
  title?: string;
  subtitle?: string;
}) {
  return (
    <Suspense>
      <SignIn title={title} subtitle={subtitle} />
    </Suspense>
  );
}
