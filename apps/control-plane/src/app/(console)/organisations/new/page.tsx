'use client';

import { DATA_REGIONS } from '@bloomonn/contracts/catalogue';
import { Button, Card, Field, SelectField, StateView } from '@bloomonn/ui';
import {
  api,
  COUNTRIES,
  fieldError,
  FormError,
  ModuleList,
  money,
  PageHeader,
  useAction,
  useResource,
  type BillingInterval,
  type Plan,
} from '@bloomonn/web-kit';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useCan } from '@/lib/operator';
import { suggestSlug } from '@/lib/slug';
import type { Tenant } from '@/lib/types';

const REGION_NAMES: Record<string, string> = { 'ap-south-1': 'Mumbai, India' };
const SHOWN = [
  'displayName',
  'slug',
  'country',
  'defaultDataRegion',
  'region',
  'ownerName',
  'ownerEmail',
  'planKey',
  'currency',
  'interval',
  'seats',
  'trialDays',
];
const TRIALS = [0, 7, 14, 30, 60, 90];

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <fieldset className="grid gap-4 border-t border-border pt-6 first:border-0 first:pt-0 md:grid-cols-[14rem_minmax(0,1fr)]">
      <legend className="sr-only">{title}</legend>
      <div aria-hidden>
        <p className="text-sm font-semibold text-text">{title}</p>
        <p className="mt-1 text-xs text-text-muted">{description}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

export default function NewOrganisationPage() {
  const can = useCan();
  const allowed = can('platform_tenant:manage');
  const plans = useResource<{ plans: Plan[] }>(allowed ? '/v1/platform/plans' : undefined);

  if (!allowed) {
    return (
      <StateView
        state="denied"
        titleAs="h1"
        title="You can't create organisations"
        description="Only console administrators set up customers."
      />
    );
  }
  if (plans.status === 'loading') {
    return <StateView state="loading" title="Loading plans" titleAs="h1" />;
  }
  if (plans.status === 'error') {
    return (
      <StateView
        state="error"
        titleAs="h1"
        title="Could not load the plans"
        description={plans.error.message}
        action={<Button onClick={plans.reload}>Try again</Button>}
      />
    );
  }
  const active = plans.data.plans.filter((plan) => plan.status === 'active');
  if (active.length === 0) {
    return (
      <StateView
        state="empty"
        titleAs="h1"
        title="Create a plan first"
        description="An organisation starts on a plan, and there is no active plan yet."
        action={
          <Button asChild>
            <Link href="/plans">Go to plans</Link>
          </Button>
        }
      />
    );
  }
  return <NewOrganisation plans={active} />;
}

function NewOrganisation({ plans }: { plans: Plan[] }) {
  const router = useRouter();
  const { busy, error, run } = useAction();
  // One key for the life of this form: pressing the button twice can only create one organisation.
  const requestKey = useRef<string>(undefined);
  const [values, setValues] = useState({
    displayName: '',
    slug: '',
    country: 'IN',
    defaultDataRegion: DATA_REGIONS[0] as string,
    ownerName: '',
    ownerEmail: '',
    planKey: plans[0]?.planKey ?? '',
    currency: '',
    interval: 'month' as BillingInterval,
    seats: '',
    trialDays: '14',
  });
  const [slugEdited, setSlugEdited] = useState(false);
  const set = (change: Partial<typeof values>) =>
    setValues((current) => ({ ...current, ...change }));

  const plan = plans.find((p) => p.planKey === values.planKey);
  const currencies = [...new Set(plan?.prices.map((price) => price.currency))];
  const currency = currencies.includes(values.currency) ? values.currency : (currencies[0] ?? '');
  const intervals =
    plan?.prices.filter((price) => price.currency === currency).map((p) => p.interval) ?? [];
  const interval = intervals.includes(values.interval)
    ? values.interval
    : (intervals[0] ?? 'month');
  const price = plan?.prices.find((p) => p.currency === currency && p.interval === interval);
  const seats = Number(values.seats || plan?.minSeats || 1);
  const host =
    typeof window === 'undefined' ? '' : window.location.hostname.replace(/^console\./, '');
  const problem = (field: string) => fieldError(error, field);

  async function submit(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      requestKey.current ??= crypto.randomUUID();
      const reply = await api<{ tenant: Tenant }>('/v1/platform/tenants', {
        method: 'POST',
        headers: { 'idempotency-key': requestKey.current },
        body: { ...values, currency, interval, seats, trialDays: Number(values.trialDays) },
      });
      router.push(`/organisations/view?id=${reply.tenant.tenantId}`);
    });
  }

  return (
    <>
      <PageHeader
        title="New organisation"
        description="Creates the organisation, its roles, its owner and its subscription, then emails the owner where to sign in."
      />
      <Card className="max-w-4xl p-6">
        <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
          <Section title="Organisation" description="The address can't be changed later.">
            <Field
              label="Name"
              value={values.displayName}
              maxLength={200}
              onChange={(e) =>
                set({
                  displayName: e.target.value,
                  ...(slugEdited ? {} : { slug: suggestSlug(e.target.value) }),
                })
              }
              error={problem('displayName')}
              className="sm:col-span-2"
            />
            <Field
              label="Address"
              hint={
                <>
                  Opens at <strong>{values.slug || 'name'}</strong>.{host}
                </>
              }
              value={values.slug}
              maxLength={63}
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => {
                setSlugEdited(true);
                set({ slug: e.target.value.toLowerCase() });
              }}
              error={problem('slug')}
              className="sm:col-span-2"
            />
            <SelectField
              label="Country"
              value={values.country}
              onChange={(e) => set({ country: e.target.value })}
              error={problem('country')}
            >
              {COUNTRIES.map((country) => (
                <option key={country.code} value={country.code}>
                  {country.name}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Data stored in"
              value={values.defaultDataRegion}
              onChange={(e) => set({ defaultDataRegion: e.target.value })}
              error={problem('defaultDataRegion') ?? problem('region')}
            >
              {DATA_REGIONS.map((region) => (
                <option key={region} value={region}>
                  {REGION_NAMES[region] ?? region}
                </option>
              ))}
            </SelectField>
          </Section>
          <Section
            title="Owner"
            description="Runs the organisation in Bloomonn and receives its invoices at first."
          >
            <Field
              label="Full name"
              autoComplete="off"
              value={values.ownerName}
              maxLength={100}
              onChange={(e) => set({ ownerName: e.target.value })}
              error={problem('ownerName')}
            />
            <Field
              label="Work email"
              type="email"
              autoComplete="off"
              value={values.ownerEmail}
              maxLength={254}
              onChange={(e) => set({ ownerEmail: e.target.value })}
              error={problem('ownerEmail')}
            />
          </Section>
          <Section title="Plan" description="Billing starts when the trial ends.">
            <SelectField
              label="Plan"
              value={values.planKey}
              onChange={(e) => set({ planKey: e.target.value })}
              error={problem('planKey')}
            >
              {plans.map((p) => (
                <option key={p.planKey} value={p.planKey}>
                  {p.name}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Currency"
              value={currency}
              onChange={(e) => set({ currency: e.target.value })}
              error={problem('currency')}
            >
              {currencies.map((code) => (
                <option key={code}>{code}</option>
              ))}
            </SelectField>
            <SelectField
              label="Billing"
              value={interval}
              onChange={(e) => set({ interval: e.target.value as BillingInterval })}
              error={problem('interval')}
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
              placeholder={String(plan?.minSeats ?? 1)}
              value={values.seats}
              onChange={(e) => set({ seats: e.target.value.replace(/\D/g, '').slice(0, 7) })}
              error={problem('seats')}
            />
            <SelectField
              label="Free trial"
              value={values.trialDays}
              onChange={(e) => set({ trialDays: e.target.value })}
              error={problem('trialDays')}
            >
              {TRIALS.map((days) => (
                <option key={days} value={days}>
                  {days === 0 ? 'None, bill today' : `${days} days`}
                </option>
              ))}
            </SelectField>
            {price ? (
              <div className="rounded-lg bg-surface-muted p-4 text-sm sm:col-span-2">
                <p className="font-semibold text-text">
                  {money(BigInt(price.unitAmountMinor) * BigInt(seats), currency)} per {interval},
                  before tax
                </p>
                <p className="mt-0.5 text-text-muted">
                  {seats.toLocaleString()} × {money(price.unitAmountMinor, currency)}
                </p>
                <div className="mt-3">
                  <ModuleList keys={plan?.entitlementKeys ?? []} />
                </div>
              </div>
            ) : null}
          </Section>
          <FormError error={error} title="The organisation was not created" shown={SHOWN} />
          <div className="flex gap-2">
            <Button type="submit" loading={busy}>
              Create organisation
            </Button>
            <Button asChild variant="secondary">
              <Link href="/">Cancel</Link>
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
