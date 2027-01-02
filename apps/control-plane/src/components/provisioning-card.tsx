'use client';

import { Alert, Button, Card, Spinner } from '@bloomonn/ui';
import { api, FormError, useAction } from '@bloomonn/web-kit';
import { Check, Circle, X } from 'lucide-react';
import type { Provisioning } from '@/lib/types';

const STEPS: Record<string, string> = {
  seed_access: 'Create the roles and the owner',
  create_subscription: 'Start the subscription',
  verify: 'Check that everything is in place',
  activate: 'Open the organisation',
  welcome_owner: 'Email the owner',
};

export function ProvisioningCard({
  base,
  provisioning,
  canManage,
  onChanged,
}: {
  base: string;
  provisioning: Provisioning;
  canManage: boolean;
  onChanged: () => void;
}) {
  const { busy, error, run } = useAction();
  const { status, steps } = provisioning;
  const current = steps.findIndex((step) => !step.done);
  return (
    <Card className="p-6">
      <h2 className="text-md font-semibold text-text">Set-up</h2>
      <p aria-live="polite" className="mt-1 text-sm text-text-muted">
        {status === 'running'
          ? 'This usually takes a few seconds. You can leave this page; it continues on its own.'
          : status === 'failed'
            ? 'Set-up stopped. Finished steps are kept, and trying again continues from here.'
            : 'Set-up is complete.'}
      </p>
      <ol className="mt-4 flex flex-col gap-3">
        {steps.map((step, index) => {
          const state = step.done ? 'done' : index !== current ? 'waiting' : status;
          return (
            <li key={step.step} className="flex items-center gap-3 text-sm">
              {state === 'done' ? (
                <Check aria-hidden className="size-5 text-success-fg" />
              ) : state === 'running' ? (
                <Spinner size="sm" label="" />
              ) : state === 'failed' ? (
                <X aria-hidden className="size-5 text-danger-fg" />
              ) : (
                <Circle aria-hidden className="size-5 text-text-subtle" />
              )}
              <span className={state === 'waiting' ? 'text-text-muted' : 'text-text'}>
                {STEPS[step.step] ?? step.step}
                <span className="sr-only">
                  {state === 'done'
                    ? ', done'
                    : state === 'running'
                      ? ', in progress'
                      : state === 'failed'
                        ? ', failed'
                        : ', not started'}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      {provisioning.lastError ? (
        <Alert
          tone={status === 'failed' ? 'danger' : 'warning'}
          title={status === 'failed' ? 'What went wrong' : 'Trying again after a problem'}
          className="mt-4"
        >
          {provisioning.lastError}
        </Alert>
      ) : null}
      {status === 'failed' && canManage ? (
        <div className="mt-4 flex flex-col gap-3">
          <FormError error={error} title="Could not start again" />
          <div>
            <Button
              loading={busy}
              onClick={() =>
                void run(async () => {
                  await api(`${base}/provisioning/retry`, { method: 'POST', body: {} });
                  onChanged();
                })
              }
            >
              Try again
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
