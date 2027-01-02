'use client';

import { Badge, Button, Card, StateView } from '@bloomonn/ui';
import {
  ModuleList,
  money,
  PageHeader,
  seatsText,
  useResource,
  type Plan,
} from '@bloomonn/web-kit';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useCan } from '@/lib/operator';

const STATUS = {
  draft: { label: 'Draft', tone: 'neutral' },
  active: { label: 'On sale', tone: 'success' },
  retired: { label: 'Retired', tone: 'warning' },
} as const;

export default function PlansPage() {
  const manage = useCan()('platform_plan:manage');
  const plans = useResource<{ plans: Plan[] }>('/v1/platform/plans');
  const create = manage ? (
    <Button asChild>
      <Link href="/plans/edit">
        <Plus aria-hidden className="size-4" />
        New plan
      </Link>
    </Button>
  ) : null;
  return (
    <>
      <PageHeader
        title="Plans"
        description="What customers can buy. A new price reaches new subscriptions only; customers keep the price they agreed to."
        actions={create}
      />
      {plans.status === 'loading' ? (
        <StateView state="loading" title="Loading plans" />
      ) : plans.status === 'error' ? (
        <StateView
          state="error"
          title="Could not load the plans"
          description={plans.error.message}
          action={<Button onClick={plans.reload}>Try again</Button>}
        />
      ) : plans.data.plans.length === 0 ? (
        <StateView
          state="empty"
          title="No plans yet"
          description="Create one to set up your first customer."
          action={create}
        />
      ) : (
        <ul className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
          {plans.data.plans.map((plan) => (
            <li key={plan.planKey}>
              <Card className="flex flex-col gap-4 p-6">
                <div className="flex items-start justify-between gap-3">
                  <h2 className="text-lg font-bold text-text">{plan.name}</h2>
                  <Badge tone={STATUS[plan.status].tone}>{STATUS[plan.status].label}</Badge>
                </div>
                {plan.description ? (
                  <p className="text-sm text-text-muted">{plan.description}</p>
                ) : null}
                <ul className="flex flex-col gap-1 text-sm text-text">
                  {plan.prices.map((price) => (
                    <li key={`${price.currency}-${price.interval}`}>
                      <strong>{money(price.unitAmountMinor, price.currency)}</strong> per seat, per{' '}
                      {price.interval}
                    </li>
                  ))}
                  <li className="text-text-muted">From {seatsText(plan.minSeats)}</li>
                </ul>
                <ModuleList keys={plan.entitlementKeys} />
                {manage ? (
                  <div>
                    <Button asChild variant="secondary" size="sm">
                      <Link href={`/plans/edit?key=${plan.planKey}`}>
                        Edit<span className="sr-only"> {plan.name}</span>
                      </Link>
                    </Button>
                  </div>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
