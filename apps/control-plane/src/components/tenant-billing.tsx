'use client';

import { Alert, Button, Card, Dialog, Field, StateView } from '@bloomonn/ui';
import {
  api,
  billingDate,
  ChangeSubscriptionDialog,
  countryName,
  Detail,
  fieldError,
  FormError,
  parsePercent,
  percent,
  SubscriptionSummary,
  useAction,
  type BillingAccount,
  type BillingOverview,
} from '@bloomonn/web-kit';
import { useState } from 'react';

/** The subscription and billing details of one organisation, with what billing staff may change. */
export function TenantBilling({
  base,
  overview,
  canManage,
  onChanged,
}: {
  base: string;
  overview: BillingOverview;
  canManage: boolean;
  onChanged: () => void;
}) {
  const [dialog, setDialog] = useState<'change' | 'tax' | 'end'>();
  const { busy, error, run, clear } = useAction();
  const { account, subscription } = overview;
  const billing = `${base}/billing`;

  if (!subscription) {
    return (
      <Card>
        <StateView
          state="empty"
          title="No subscription yet"
          description="Set-up creates it. Nothing is billed until then."
        />
      </Card>
    );
  }
  const ending = subscription.cancelAtPeriodEnd;
  const close = () => {
    clear();
    setDialog(undefined);
  };
  const setCancellation = (cancelAtPeriodEnd: boolean) =>
    void run(async () => {
      await api(`${billing}/subscription/cancellation`, {
        method: 'PUT',
        body: { cancelAtPeriodEnd, version: subscription.version },
      });
      setDialog(undefined);
      onChanged();
    });

  return (
    <Card className="p-6">
      <h2 className="mb-4 text-md font-semibold text-text">Subscription</h2>
      <SubscriptionSummary subscription={subscription} />
      {canManage ? (
        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="secondary" disabled={ending} onClick={() => setDialog('change')}>
            {subscription.status === 'canceled' ? 'Start again' : 'Change plan or seats'}
          </Button>
          {subscription.status === 'canceled' ? null : ending ? (
            <Button variant="secondary" loading={busy} onClick={() => setCancellation(false)}>
              Keep the subscription
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => setDialog('end')}>
              End subscription
            </Button>
          )}
        </div>
      ) : null}
      {dialog === undefined ? (
        <FormError error={error} title="Could not change the subscription" />
      ) : null}
      {account ? (
        <div className="mt-6 border-t border-border pt-5">
          <div className="flex items-start justify-between gap-4">
            <h3 className="text-sm font-semibold text-text">Billing details</h3>
            {canManage ? (
              <Button variant="secondary" size="sm" onClick={() => setDialog('tax')}>
                Set tax
              </Button>
            ) : null}
          </div>
          <dl className="mt-3 grid gap-4 sm:grid-cols-2">
            <Detail label="Billed to">
              {account.legalName}, {countryName(account.country)}
            </Detail>
            <Detail label="Invoices go to">
              <span className="break-all">{account.billingEmail}</span>
            </Detail>
            <Detail label="Tax number">{account.taxId || 'Not given'}</Detail>
            <Detail label="Tax on invoices">
              {account.taxRateBp > 0
                ? `${account.taxLabel} at ${percent(account.taxRateBp)}`
                : 'None'}
            </Detail>
          </dl>
        </div>
      ) : null}

      {dialog === 'change' ? (
        <ChangeSubscriptionDialog
          base={billing}
          overview={overview}
          subscription={subscription}
          onClose={close}
          onChanged={() => {
            close();
            onChanged();
          }}
        />
      ) : null}
      {dialog === 'tax' && account ? (
        <TaxDialog
          billing={billing}
          account={account}
          onClose={close}
          onSaved={() => {
            close();
            onChanged();
          }}
        />
      ) : null}
      {dialog === 'end' ? (
        <Dialog
          open
          onClose={close}
          title="End this subscription?"
          description={`Modules stay on until ${billingDate(subscription.currentPeriodEnd)} and then switch off. People and records stay.`}
        >
          <FormError error={error} title="Could not end the subscription" />
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>
              Keep it
            </Button>
            <Button variant="danger" loading={busy} onClick={() => setCancellation(true)}>
              End on {billingDate(subscription.currentPeriodEnd)}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </Card>
  );
}

function TaxDialog({
  billing,
  account,
  onClose,
  onSaved,
}: {
  billing: string;
  account: BillingAccount;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [label, setLabel] = useState(account.taxLabel);
  const [rate, setRate] = useState(
    account.taxRateBp ? percent(account.taxRateBp).slice(0, -1) : '',
  );
  const [invalid, setInvalid] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <Dialog
      open
      onClose={onClose}
      title="Set tax on invoices"
      description="Applies to new invoices. Leave the rate empty to charge no tax."
    >
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          const taxRateBp = rate.trim() === '' ? 0 : parsePercent(rate);
          setInvalid(taxRateBp === undefined);
          if (taxRateBp === undefined) return;
          void run(async () => {
            await api(`${billing}/tax`, { method: 'PUT', body: { taxLabel: label, taxRateBp } });
            onSaved();
          });
        }}
      >
        <Alert tone="info" title="Confirm the rate with your accountant">
          Bloomonn does not work out tax. It applies exactly what you enter here.
        </Alert>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Name on the invoice"
            placeholder="GST"
            value={label}
            maxLength={30}
            onChange={(e) => setLabel(e.target.value)}
            error={fieldError(error, 'taxLabel')}
          />
          <Field
            label="Rate, in percent"
            inputMode="decimal"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            error={
              invalid
                ? 'Enter a rate from 0 to 100, with up to two decimals'
                : fieldError(error, 'taxRateBp')
            }
          />
        </div>
        <FormError error={error} title="Could not save" shown={['taxLabel', 'taxRateBp']} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Save tax
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
