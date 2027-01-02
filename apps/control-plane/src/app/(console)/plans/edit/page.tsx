'use client';

import { BILLING_CURRENCIES, ENTITLEMENT_KEYS } from '@bloomonn/contracts/catalogue';
import { Alert, Button, Card, Field, inputClass, SelectField, StateView } from '@bloomonn/ui';
import {
  api,
  fieldError,
  FormError,
  moduleName,
  PageHeader,
  parseAmount,
  priceText,
  useAction,
  useResource,
  type BillingInterval,
  type Plan,
} from '@bloomonn/web-kit';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { useCan } from '@/lib/operator';

const INTERVALS: { value: BillingInterval; label: string }[] = [
  { value: 'month', label: 'Per month' },
  { value: 'year', label: 'Per year' },
];
const SHOWN = ['planKey', 'name', 'description', 'minSeats', 'prices', 'entitlementKeys'];
const suggestKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+|_+$/g, '')
    .slice(0, 63);

function EditPlan() {
  const key = useSearchParams().get('key');
  const allowed = useCan()('platform_plan:manage');
  const plans = useResource<{ plans: Plan[] }>(allowed ? '/v1/platform/plans' : undefined);
  if (!allowed) {
    return (
      <StateView
        state="denied"
        titleAs="h1"
        title="You can't change plans"
        description="Only console administrators set plans and prices."
      />
    );
  }
  if (plans.status === 'loading') {
    return <StateView state="loading" title="Loading the plan" titleAs="h1" />;
  }
  if (plans.status === 'error') {
    return (
      <StateView
        state="error"
        titleAs="h1"
        title="Could not load the plan"
        description={plans.error.message}
        action={<Button onClick={plans.reload}>Try again</Button>}
      />
    );
  }
  const plan = plans.data.plans.find((p) => p.planKey === key);
  if (key && !plan) {
    return (
      <StateView
        state="empty"
        titleAs="h1"
        title="This plan doesn't exist"
        action={
          <Button asChild>
            <Link href="/plans">All plans</Link>
          </Button>
        }
      />
    );
  }
  return <PlanForm plan={plan} taken={plans.data.plans.map((p) => p.planKey)} />;
}

function PlanForm({ plan, taken }: { plan: Plan | undefined; taken: string[] }) {
  const router = useRouter();
  const { busy, error, run } = useAction();
  const [name, setName] = useState(plan?.name ?? '');
  const [planKey, setPlanKey] = useState(plan?.planKey ?? '');
  const [keyEdited, setKeyEdited] = useState(Boolean(plan));
  const [description, setDescription] = useState(plan?.description ?? '');
  const [status, setStatus] = useState<Plan['status']>(plan?.status ?? 'draft');
  const [minSeats, setMinSeats] = useState(String(plan?.minSeats ?? 1));
  const [modules, setModules] = useState<string[]>(plan?.entitlementKeys ?? []);
  const [prices, setPrices] = useState<Record<string, string>>(
    Object.fromEntries(
      plan?.prices.map((p) => [
        `${p.currency}:${p.interval}`,
        priceText(p.unitAmountMinor, p.currency),
      ]) ?? [],
    ),
  );
  const [problems, setProblems] = useState<Record<string, string>>({});

  function submit(event: FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!plan && taken.includes(planKey)) found['planKey'] = 'Another plan already uses this key';
    const parsed: Plan['prices'] = [];
    for (const currency of BILLING_CURRENCIES) {
      for (const { value: interval } of INTERVALS) {
        const text = prices[`${currency}:${interval}`]?.trim();
        if (!text) continue;
        const unitAmountMinor = parseAmount(text, currency);
        if (unitAmountMinor === undefined) {
          found[`${currency}:${interval}`] = 'Enter an amount such as 199 or 199.50';
        } else {
          parsed.push({ currency, interval, unitAmountMinor });
        }
      }
    }
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    void run(async () => {
      await api(`/v1/platform/plans/${encodeURIComponent(planKey || '-')}`, {
        method: 'PUT',
        body: {
          name,
          description,
          status,
          minSeats: Math.max(1, Number(minSeats)),
          prices: parsed,
          entitlementKeys: modules,
        },
      });
      router.push('/plans');
    });
  }

  return (
    <>
      <PageHeader title={plan ? `Edit ${plan.name}` : 'New plan'} />
      <Card className="max-w-3xl p-6">
        <form onSubmit={submit} noValidate className="flex flex-col gap-8">
          {plan ? (
            <Alert tone="info" title="Who your changes reach">
              Prices apply to new subscriptions and plan changes. Modules change for everyone on
              this plan at once.
            </Alert>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Name"
              value={name}
              maxLength={100}
              onChange={(e) => {
                setName(e.target.value);
                if (!keyEdited) setPlanKey(suggestKey(e.target.value));
              }}
              error={fieldError(error, 'name')}
            />
            <Field
              label="Key"
              hint={plan ? 'Fixed once created.' : "Used in reports. Can't be changed later."}
              value={planKey}
              disabled={Boolean(plan)}
              maxLength={63}
              onChange={(e) => {
                setKeyEdited(true);
                setPlanKey(e.target.value);
              }}
              error={problems['planKey'] ?? fieldError(error, 'planKey')}
            />
            <Field
              label="Description (optional)"
              value={description}
              maxLength={500}
              onChange={(e) => setDescription(e.target.value)}
              error={fieldError(error, 'description')}
              className="sm:col-span-2"
            />
            <SelectField
              label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as Plan['status'])}
            >
              <option value="draft">Draft, not for sale</option>
              <option value="active">On sale</option>
              <option value="retired">Retired, existing customers keep it</option>
            </SelectField>
            <Field
              label="Minimum seats"
              inputMode="numeric"
              value={minSeats}
              onChange={(e) => setMinSeats(e.target.value.replace(/\D/g, '').slice(0, 7))}
              error={fieldError(error, 'minSeats')}
            />
          </div>

          <fieldset>
            <legend className="text-md font-semibold text-text">Price per seat, before tax</legend>
            <p className="mt-1 mb-3 text-sm text-text-muted">
              Leave a price empty when the plan isn&apos;t sold that way.
            </p>
            <div className="flex flex-col gap-4">
              {BILLING_CURRENCIES.map((currency) => (
                <div key={currency} className="grid grid-cols-[3rem_1fr_1fr] items-start gap-3">
                  <span aria-hidden className="pt-9 text-sm font-semibold text-text">
                    {currency}
                  </span>
                  {INTERVALS.map(({ value, label }) => {
                    const cell = `${currency}:${value}`;
                    return (
                      <div key={value} className="flex flex-col gap-1.5">
                        <label htmlFor={cell} className="text-xs text-text-muted">
                          <span className="sr-only">{currency} </span>
                          {label}
                        </label>
                        <input
                          id={cell}
                          inputMode="decimal"
                          className={inputClass}
                          value={prices[cell] ?? ''}
                          aria-invalid={problems[cell] ? true : undefined}
                          aria-describedby={problems[cell] ? `${cell}-error` : undefined}
                          onChange={(e) =>
                            setPrices((current) => ({ ...current, [cell]: e.target.value }))
                          }
                        />
                        {problems[cell] ? (
                          <p id={`${cell}-error`} className="text-xs font-medium text-danger-fg">
                            {problems[cell]}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <FieldProblem text={fieldError(error, 'prices')} />
          </fieldset>

          <fieldset>
            <legend className="mb-3 text-md font-semibold text-text">Modules included</legend>
            <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
              {ENTITLEMENT_KEYS.map((value) => (
                <label key={value} className="flex min-h-9 items-center gap-3 text-sm text-text">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={modules.includes(value)}
                    onChange={(e) =>
                      setModules((current) =>
                        e.target.checked
                          ? [...current, value]
                          : current.filter((item) => item !== value),
                      )
                    }
                  />
                  {moduleName(value)}
                </label>
              ))}
            </div>
            <FieldProblem text={fieldError(error, 'entitlementKeys')} />
          </fieldset>

          <FormError error={error} title="The plan was not saved" shown={SHOWN} />
          <div className="flex gap-2">
            <Button type="submit" loading={busy}>
              Save plan
            </Button>
            <Button asChild variant="secondary">
              <Link href="/plans">Cancel</Link>
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}

function FieldProblem({ text }: { text: string | undefined }) {
  return text ? (
    <p role="alert" className="mt-2 text-xs font-medium text-danger-fg">
      {text}
    </p>
  ) : null;
}

export default function EditPlanPage() {
  return (
    <Suspense>
      <EditPlan />
    </Suspense>
  );
}
