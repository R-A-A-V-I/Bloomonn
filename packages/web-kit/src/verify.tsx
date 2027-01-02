'use client';

import { Alert, Button, Card, Field, StateView } from '@bloomonn/ui';
import { Copy, Download } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { AuthFrame } from './auth-frame';
import { api, ApiError, safeNext } from './api';
import { getAuthSession } from './auth-session';

type Step =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'verified' }
  | { kind: 'challenge'; backup: boolean }
  | { kind: 'intro' }
  | { kind: 'enrol'; secret: string; qr: string; backupCodes: string[] }
  | { kind: 'codes'; backupCodes: string[] };

function Verify() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    getAuthSession()
      .then((current) => {
        if (!current) {
          router.replace(
            `/sign-in?next=${encodeURIComponent(`/verify?next=${encodeURIComponent(next)}`)}`,
          );
          return;
        }
        const amr = (current.session.amr ?? '').split(' ');
        if (amr.some((m) => m === 'totp' || m === 'passkey' || m === 'backup_code'))
          setStep({ kind: 'verified' });
        else
          setStep(
            current.user.twoFactorEnabled
              ? { kind: 'challenge', backup: false }
              : { kind: 'intro' },
          );
      })
      .catch((err: unknown) =>
        setStep({
          kind: 'error',
          message: err instanceof ApiError ? err.message : 'Something went wrong.',
        }),
      );
  }, [next, router]);

  async function startEnrolment() {
    setBusy(true);
    setError(undefined);
    try {
      const reply = await api<{ totpURI: string; backupCodes: string[] }>(
        '/v1/auth/two-factor/enable',
        {
          method: 'POST',
          body: {},
        },
      );
      const secret = new URL(reply.totpURI).searchParams.get('secret') ?? '';
      const qr = await QRCode.toDataURL(reply.totpURI, {
        margin: 1,
        width: 192,
        color: { dark: '#0B0D47' },
      });
      setStep({ kind: 'enrol', secret, qr, backupCodes: reply.backupCodes });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    const backup = step.kind === 'challenge' && step.backup;
    setBusy(true);
    setError(undefined);
    try {
      await api(
        backup ? '/v1/auth/two-factor/verify-backup-code' : '/v1/auth/two-factor/verify-totp',
        {
          method: 'POST',
          body: { code: code.trim() },
        },
      );
      if (step.kind === 'enrol') {
        setStep({ kind: 'codes', backupCodes: step.backupCodes });
      } else {
        router.replace(next);
      }
    } catch (err) {
      setError(
        err instanceof ApiError && err.status < 500
          ? backup
            ? 'That backup code is not valid or was already used.'
            : 'That code is not right. Codes change every 30 seconds; enter the one showing now.'
          : 'Something went wrong. Try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  const codeField = (backup: boolean) => (
    <Field
      label={backup ? 'Backup code' : '6-digit code from your app'}
      name="code"
      inputMode={backup ? 'text' : 'numeric'}
      autoComplete="one-time-code"
      maxLength={backup ? 32 : 6}
      required
      value={code}
      onChange={(e) => setCode(backup ? e.target.value : e.target.value.replace(/\D/g, ''))}
      error={error}
    />
  );

  switch (step.kind) {
    case 'loading':
      return (
        <StateView
          state="loading"
          title="Checking your session"
          titleAs="h1"
          className="min-h-dvh"
        />
      );
    case 'error':
      return (
        <StateView
          state="error"
          title="Could not check your session"
          description={step.message}
          action={<Button onClick={() => window.location.reload()}>Try again</Button>}
          titleAs="h1"
          className="min-h-dvh"
        />
      );
    case 'verified':
      return (
        <AuthFrame title="You're verified" subtitle="This session already used your second factor.">
          <Button size="lg" className="w-full" onClick={() => router.replace(next)}>
            Continue
          </Button>
        </AuthFrame>
      );
    case 'challenge':
      return (
        <AuthFrame
          title="Confirm it's you"
          subtitle={
            step.backup
              ? 'Enter one of the backup codes you saved when you set up your authenticator app. Each works once.'
              : 'Open your authenticator app and enter the code for Bloomonn.'
          }
        >
          <form onSubmit={submitCode} className="flex flex-col gap-5" noValidate>
            {codeField(step.backup)}
            <Button
              type="submit"
              size="lg"
              loading={busy}
              disabled={step.backup ? code.length < 6 : code.length !== 6}
            >
              Verify
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setCode('');
                setError(undefined);
                setStep({ kind: 'challenge', backup: !step.backup });
              }}
            >
              {step.backup ? 'Use my authenticator app' : 'Use a backup code instead'}
            </Button>
          </form>
        </AuthFrame>
      );
    case 'intro':
      return (
        <AuthFrame
          title="Add a second step to sign-in"
          subtitle="Owners and administrators confirm sign-in with an authenticator app, such as Google Authenticator, Microsoft Authenticator or 1Password. It takes about a minute."
        >
          <div className="flex flex-col gap-5">
            {error ? (
              <Alert tone="danger" title="Could not start set-up">
                {error}
              </Alert>
            ) : null}
            <Button size="lg" loading={busy} onClick={startEnrolment}>
              Set up authenticator app
            </Button>
            <Button variant="ghost" onClick={() => router.replace(next)}>
              Not now
            </Button>
          </div>
        </AuthFrame>
      );
    case 'enrol':
      return (
        <AuthFrame
          title="Scan this code"
          subtitle="In your authenticator app, add an account and scan the code."
        >
          <form onSubmit={submitCode} className="flex flex-col gap-5" noValidate>
            <Card className="flex flex-col items-center gap-3 p-5">
              {/* A data URL made in the browser; the secret never leaves this page except to your app. */}
              <img
                src={step.qr}
                alt="QR code for your authenticator app"
                width={192}
                height={192}
              />
              <details className="w-full text-xs text-text-muted">
                <summary className="cursor-pointer font-semibold">
                  Can't scan? Enter this key instead
                </summary>
                <code className="mt-2 block font-mono text-sm break-all text-text select-all">
                  {step.secret}
                </code>
              </details>
            </Card>
            {codeField(false)}
            <Button type="submit" size="lg" loading={busy} disabled={code.length !== 6}>
              Turn on two-step sign-in
            </Button>
          </form>
        </AuthFrame>
      );
    case 'codes':
      return <BackupCodes codes={step.backupCodes} onDone={() => router.replace(next)} />;
  }
}

function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = `Bloomonn backup codes. Each code works once.\n\n${codes.join('\n')}\n`;
  return (
    <AuthFrame
      title="Save your backup codes"
      subtitle="If you lose your phone, each of these codes lets you sign in once. Keep them somewhere safe, like a password manager. They won't be shown again."
    >
      <div className="flex flex-col gap-5">
        <Card className="grid grid-cols-2 gap-x-6 gap-y-1.5 p-5 font-mono text-sm text-text">
          {codes.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </Card>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => {
              void navigator.clipboard.writeText(text).then(() => setCopied(true));
            }}
          >
            <Copy aria-hidden className="size-4" />
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button variant="secondary" className="flex-1" asChild>
            <a
              href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`}
              download="bloomonn-backup-codes.txt"
            >
              <Download aria-hidden className="size-4" />
              Download
            </a>
          </Button>
        </div>
        <Button size="lg" onClick={onDone}>
          I've saved them
        </Button>
      </div>
    </AuthFrame>
  );
}

/** The second-factor page: set up an authenticator app, or confirm with one. */
export function VerifyPage() {
  return (
    <Suspense>
      <Verify />
    </Suspense>
  );
}
