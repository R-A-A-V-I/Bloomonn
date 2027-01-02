'use client';

import { Alert, Button, Card, StateView } from '@bloomonn/ui';
import {
  api,
  billingDate,
  ChangeSubscriptionDialog,
  Detail,
  FormError,
  InvoiceTable,
  ModuleList,
  money,
  PageHeader,
  percent,
  countryName,
  SubscriptionSummary,
  useAction,
  useResource,
  type BillingAccount,
  type BillingOverview,
  type Subscription,
} from '@bloomonn/web-kit';
import Link from 'next/link';
import { useState } from 'react';
import { AccountDialog } from '@/components/billing-account-dialog';
import { can } from '@/lib/api';
import { useSession } from '@/lib/session';

const BASE = '/v1/billing';

export default function BillingPage() {
  const { state } = useSession();
  const me = state.status === 'ready' ? state.me : undefined;
  const allowed = can(me, 'billing:read');
  const manage = can(me, 'billing:manage');
  const overview = useResource<BillingOverview>(allowed ? BASE : undefined);
  const [dialog, setDialog] = useState<'change' | 'account'>();
  const [notice, setNotice] = useState<{ title: string; invoiceId?: string }>();

  if (!allowed) {
    return (
      <StateView
        state="denied"
        titleAs="h1"
        title="You don't have access to billing"
        description={
          me?.stepUpRequired
            ? 'Verify with your second factor to use your owner access.'
            : 'Only owners of this organisation see its plan and invoices.'
        }
      />
    );
  }
  if (overview.status === 'loading') {
    return <StateView state="loading" title="Loading your plan" titleAs="h1" />;
  }
  if (overview.status === 'error') {
    return (
      <StateView
        state="error"
        titleAs="h1"
        title="Could not load your plan"
        description={overview.error.message}
        action={<Button onClick={overview.reload}>Try again</Button>}
      />
    );
  }

  const { account, subscription } = overview.data;
  return (
    <>
      <PageHeader
        title="Plan and billing"
        description={`The plan, billing details and invoices of ${me?.tenant.displayName ?? 'this organisation'}.`}
      />
      <div aria-live="polite">
        {notice ? (
          <Alert tone="success" title={notice.title} className="mb-6">
            {notice.invoiceId ? (
              <Link
                href={`/settings/billing/invoice?id=${notice.invoiceId}`}
                className="font-semibold underline"
              >
                View the invoice
              </Link>
            ) : null}
          </Alert>
        ) : null}
      </div>
      {!subscription || !account ? (
        <Card>
          <StateView
            state="empty"
            title="This organisation has no subscription yet"
            description="Contact Bloomonn to choose a plan."
          />
        </Card>
      ) : (
        <div className="flex flex-col gap-8">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Card className="flex flex-col gap-6 p-6">
              <h2 className="sr-only">Plan</h2>
              <SubscriptionSummary subscription={subscription} />
              <div>
                <h3 className="mb-2 text-xs font-semibold text-text-muted">Modules you can use</h3>
                <ModuleList keys={overview.data.entitlementKeys} />
              </div>
              {manage ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => setDialog('change')}
                    disabled={subscription.cancelAtPeriodEnd}
                  >
                    {subscription.status === 'canceled' ? 'Start again' : 'Change plan or seats'}
                  </Button>
                  {subscription.status !== 'canceled' ? (
                    <Cancellation
                      subscription={subscription}
                      onChanged={(title) => {
                        setNotice({ title });
                        overview.reload();
                      }}
                    />
                  ) : null}
                </div>
              ) : null}
            </Card>
            <AccountCard
              account={account}
              onEdit={manage ? () => setDialog('account') : undefined}
            />
          </div>
          <section>
            <h2 className="mb-3 text-md font-semibold text-text">Invoices</h2>
            <InvoiceTable
              key={notice?.invoiceId ?? ''}
              base={BASE}
              hrefOf={(id) => `/settings/billing/invoice?id=${id}`}
            />
          </section>
          {dialog === 'change' ? (
            <ChangeSubscriptionDialog
              base={BASE}
              overview={overview.data}
              subscription={subscription}
              onClose={() => setDialog(undefined)}
              onChanged={(result) => {
                setDialog(undefined);
                setNotice({
                  title:
                    result.effective === 'renewal'
                      ? `Your change is planned for ${billingDate(subscription.currentPeriodEnd)}`
                      : result.invoiceId
                        ? `Your plan is updated. ${money(result.dueNowMinor, subscription.currency)} was invoiced.`
                        : 'Your plan is updated',
                  ...(result.invoiceId ? { invoiceId: result.invoiceId } : {}),
                });
                overview.reload();
              }}
            />
          ) : null}
          {dialog === 'account' ? (
            <AccountDialog
              account={account}
              onClose={() => setDialog(undefined)}
              onSaved={(saved) => {
                setDialog(undefined);
                setNotice({ title: 'Billing details saved. New invoices will use them.' });
                overview.set({ ...overview.data, account: saved });
              }}
            />
          ) : null}
        </div>
      )}
    </>
  );
}

function Cancellation({
  subscription,
  onChanged,
}: {
  subscription: Subscription;
  onChanged: (title: string) => void;
}) {
  const { busy, error, run } = useAction();
  const [confirming, setConfirming] = useState(false);
  const ending = subscription.cancelAtPeriodEnd;
  const end = billingDate(subscription.currentPeriodEnd);

  function change() {
    void run(async () => {
      await api(`${BASE}/subscription/cancellation`, {
        method: 'PUT',
        body: { cancelAtPeriodEnd: !ending, version: subscription.version },
      });
      setConfirming(false);
      onChanged(
        ending ? 'Your subscription will continue' : `Your subscription will end on ${end}`,
      );
    });
  }

  if (ending) {
    return (
      <>
        <Button onClick={change} loading={busy}>
          Keep my subscription
        </Button>
        <FormError error={error} title="Could not keep the subscription" />
      </>
    );
  }
  return confirming ? (
    <div className="flex w-full flex-col gap-3 rounded-lg border border-border p-4">
      <p className="text-sm text-text">
        Your modules work until <strong>{end}</strong> and then switch off. Your people and records
        stay, and you can start again at any time.
      </p>
      <FormError error={error} title="Could not end the subscription" />
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" onClick={change} loading={busy}>
          End on {end}
        </Button>
        <Button variant="secondary" onClick={() => setConfirming(false)}>
          Keep it
        </Button>
      </div>
    </div>
  ) : (
    <Button variant="ghost" onClick={() => setConfirming(true)}>
      End subscription
    </Button>
  );
}

function AccountCard({
  account,
  onEdit,
}: {
  account: BillingAccount;
  onEdit: (() => void) | undefined;
}) {
  const address = [
    account.addressLine1,
    account.addressLine2,
    account.city,
    account.region,
    account.postalCode,
    countryName(account.country),
  ].filter(Boolean);
  return (
    <Card className="p-6">
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-md font-semibold text-text">Billing details</h2>
        {onEdit ? (
          <Button variant="secondary" size="sm" onClick={onEdit}>
            Edit
          </Button>
        ) : null}
      </div>
      <dl className="mt-4 flex flex-col gap-4">
        <Detail label="Billed to">{account.legalName}</Detail>
        <Detail label="Invoices go to">
          <span className="break-all">{account.billingEmail}</span>
        </Detail>
        <Detail label="Address">
          {address.join(', ')}
          {account.addressLine1 ? null : (
            <span className="block text-text-muted">
              Add your address so it appears on invoices.
            </span>
          )}
        </Detail>
        {account.taxId ? <Detail label="Tax number">{account.taxId}</Detail> : null}
        {account.taxRateBp > 0 ? (
          <Detail label="Tax on invoices">
            {account.taxLabel || 'Tax'} at {percent(account.taxRateBp)}
          </Detail>
        ) : null}
      </dl>
    </Card>
  );
}
