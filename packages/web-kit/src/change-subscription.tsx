'use client';

import { Alert, Button, Dialog, Field, SelectField, Spinner } from '@bloomonn/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { api, type ApiError } from './api';
import type {
  BillingInterval,
  BillingOverview,
  ChangeResult,
  Plan,
  Subscription,
} from './billing-types';
import { toApiError, useAction } from './data';
import { fieldError, FormError } from './form';
import { billingDate, money } from './money';

const SHOWN = ['planKey', 'seats', 'interval'];

/** The plans to offer: active ones, plus the current plan even when it is no longer sold. */
function choices(overview: BillingOverview, sub: Subscription): Plan[] {
  const plans = overview.availablePlans;
  if (sub.status === 'canceled' || plans.some((plan) => plan.planKey === sub.planKey)) return plans;
  const current: Plan = {
    planKey: sub.planKey,
    name: sub.planName,
    description: '',
    status: 'retired',
    minSeats: 1,
    prices: [
      { currency: sub.currency, interval: sub.interval, unitAmountMinor: sub.unitAmountMinor },
    ],
    entitlementKeys: [],
  };
  return [current, ...plans];
}

/**
 * Change plan, interval or seats. The cost always comes from the API's own preview, so what people
 * agree to is exactly what they are charged.
 */
export function ChangeSubscriptionDialog({
  base,
  overview,
  subscription: sub,
  onClose,
  onChanged,
}: {
  base: string;
  overview: BillingOverview;
  subscription: Subscription;
  onClose: () => void;
  onChanged: (result: ChangeResult) => void;
}) {
  const plans = choices(overview, sub);
  const [planKey, setPlanKey] = useState(
    plans.some((p) => p.planKey === sub.planKey) ? sub.planKey : (plans[0]?.planKey ?? ''),
  );
  const [interval, setBillingInterval] = useState<BillingInterval>(sub.interval);
  const [seats, setSeats] = useState(String(sub.seats));
  const [preview, setPreview] = useState<{
    key: string;
    result?: ChangeResult;
    error?: ApiError;
  }>();
  const { busy, error, run } = useAction();

  const plan = plans.find((p) => p.planKey === planKey);
  const intervals = plan?.prices.map((price) => price.interval) ?? [];
  const chosenInterval = intervals.includes(interval) ? interval : (intervals[0] ?? interval);
  const count = /^\d{1,7}$/.test(seats) ? Number(seats) : 0;
  const unchanged =
    sub.status !== 'canceled' &&
    !sub.pendingChange &&
    planKey === sub.planKey &&
    chosenInterval === sub.interval &&
    count === sub.seats;
  const body = { planKey, interval: chosenInterval, seats: count, version: sub.version };
  const key = JSON.stringify(body);
  const ready = count > 0 && planKey !== '' && !unchanged;

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<ChangeResult>(`${base}/subscription/preview`, {
        method: 'POST',
        body: JSON.parse(key) as object,
        signal: controller.signal,
      })
        .then((result) => setPreview({ key, result }))
        .catch((failure: unknown) => {
          if (!controller.signal.aborted) setPreview({ key, error: toApiError(failure) });
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, key, ready]);

  const current = ready && preview?.key === key ? preview : undefined;
  const result = current?.result;
  const problem = error ?? current?.error;

  async function submit(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      onChanged(await api<ChangeResult>(`${base}/subscription`, { method: 'PUT', body }));
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={sub.status === 'canceled' ? 'Start a new subscription' : 'Change plan or seats'}
      description="More seats or a higher plan start today. Fewer seats or a lower plan start at the next renewal."
    >
      {plans.length === 0 ? (
        <Alert tone="info" title="No plans are available right now">
          Contact Bloomonn to change your plan.
        </Alert>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          <SelectField
            label="Plan"
            value={planKey}
            onChange={(e) => setPlanKey(e.target.value)}
            error={fieldError(problem, 'planKey')}
          >
            {plans.map((p) => (
              <option key={p.planKey} value={p.planKey}>
                {p.name}
              </option>
            ))}
          </SelectField>
          <div className="grid grid-cols-2 gap-4">
            <SelectField
              label="Billing"
              value={chosenInterval}
              onChange={(e) => setBillingInterval(e.target.value as BillingInterval)}
              error={fieldError(problem, 'interval')}
            >
              {intervals.map((value) => (
                <option key={value} value={value}>
                  {value === 'month' ? 'Monthly' : 'Yearly'}
                </option>
              ))}
            </SelectField>
            <Field
              label="Seats"
              inputMode="numeric"
              value={seats}
              onChange={(e) => setSeats(e.target.value.replace(/\D/g, '').slice(0, 7))}
              error={fieldError(problem, 'seats')}
            />
          </div>
          <div aria-live="polite" className="min-h-16">
            {result ? (
              <dl className="flex flex-col gap-2 rounded-lg bg-surface-muted p-4">
                <div className="flex justify-between gap-4">
                  <dt>Starts</dt>
                  <dd className="font-semibold">
                    {result.effective === 'now' ? 'Today' : billingDate(sub.currentPeriodEnd)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Invoiced now</dt>
                  <dd className="font-semibold">{money(result.dueNowMinor, sub.currency)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Each {chosenInterval} after that</dt>
                  <dd className="font-semibold">{money(result.renewalMinor, sub.currency)}</dd>
                </div>
              </dl>
            ) : ready && !current ? (
              <p className="flex items-center gap-2 text-text-muted">
                <Spinner size="sm" label="" /> Working out the cost
              </p>
            ) : null}
          </div>
          <FormError error={problem} title="This change is not possible" shown={SHOWN} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!result}>
              {sub.status === 'canceled' ? 'Start subscription' : 'Confirm change'}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
