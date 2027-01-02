'use client';

import {
  ENTITLEMENT_KEYS,
  isEntitlementKey,
  MODULE_ENTITLEMENTS,
} from '@bloomonn/contracts/catalogue';
import { Alert, Badge, Button, Card, StateView, type Tone } from '@bloomonn/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { BillingAccount, Invoice, Subscription } from './billing-types';
import { countryName } from './countries';
import { usePages } from './data';
import { billingDate, money, percent } from './money';

export const moduleName = (key: string): string =>
  isEntitlementKey(key) ? MODULE_ENTITLEMENTS[key] : key;

export const seatsText = (seats: number) =>
  `${seats.toLocaleString()} ${seats === 1 ? 'seat' : 'seats'}`;

const SUBSCRIPTION_STATUS: Record<
  Subscription['status'],
  { label: string; tone: Tone | 'neutral' }
> = {
  trialing: { label: 'Trial', tone: 'info' },
  active: { label: 'Active', tone: 'success' },
  past_due: { label: 'Payment overdue', tone: 'danger' },
  canceled: { label: 'Ended', tone: 'neutral' },
};

export function SubscriptionBadge({ status }: { status: Subscription['status'] }) {
  const { label, tone } = SUBSCRIPTION_STATUS[status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function InvoiceBadge({ invoice }: { invoice: Pick<Invoice, 'status' | 'dueAt'> }) {
  if (invoice.status === 'paid') return <Badge tone="success">Paid</Badge>;
  if (invoice.status === 'void') return <Badge>Void</Badge>;
  return new Date(invoice.dueAt) < new Date() ? (
    <Badge tone="danger">Overdue</Badge>
  ) : (
    <Badge tone="warning">Due</Badge>
  );
}

/** A label and its value, in a definition list. */
export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold text-text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm text-text">{children}</dd>
    </div>
  );
}

/** Plan, price, dates and what happens next. */
export function SubscriptionSummary({ subscription: sub }: { subscription: Subscription }) {
  const per = sub.interval === 'month' ? 'month' : 'year';
  const pending = sub.pendingChange;
  const end = billingDate(sub.currentPeriodEnd);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-xl font-bold text-text">{sub.planName}</p>
        <SubscriptionBadge status={sub.status} />
      </div>
      <dl className="grid gap-4 sm:grid-cols-3">
        <Detail label="Seats">{seatsText(sub.seats)}</Detail>
        <Detail label="Price">
          {money(sub.unitAmountMinor, sub.currency)} per seat, per {per}
        </Detail>
        <Detail
          label={
            sub.status === 'canceled'
              ? 'Ended on'
              : sub.cancelAtPeriodEnd
                ? 'Ends on'
                : sub.status === 'trialing'
                  ? 'Trial ends, billing starts'
                  : 'Renews on'
          }
        >
          {end}
        </Detail>
      </dl>
      {sub.cancelAtPeriodEnd ? (
        <Alert tone="warning" title={`This subscription ends on ${end}`}>
          Modules switch off that day. The organisation, its people and its records stay.
        </Alert>
      ) : null}
      {pending ? (
        <Alert tone="info" title={`A change is planned for ${end}`}>
          {pending.planName}, {seatsText(pending.seats)}, at{' '}
          {money(pending.unitAmountMinor, sub.currency)} per seat, per {pending.interval}.
        </Alert>
      ) : null}
    </div>
  );
}

export function ModuleList({ keys }: { keys: readonly string[] }) {
  if (keys.length === 0) return <p className="text-sm text-text-muted">No modules are on.</p>;
  if (ENTITLEMENT_KEYS.every((key) => keys.includes(key))) {
    return <Badge tone="info">All {ENTITLEMENT_KEYS.length} modules</Badge>;
  }
  return (
    <ul className="flex flex-wrap gap-2">
      {keys.map((key) => (
        <li key={key}>
          <Badge tone="info">{moduleName(key)}</Badge>
        </li>
      ))}
    </ul>
  );
}

/** Invoices, newest first. `base` is the billing path of the organisation being looked at. */
export function InvoiceTable({
  base,
  hrefOf,
}: {
  base: string;
  hrefOf: (invoiceId: string) => string;
}) {
  const pages = usePages<Invoice>(`${base}/invoices?pageSize=25`, 'invoices');
  if (pages.status === 'loading') return <StateView state="loading" title="Loading invoices" />;
  if (pages.status === 'error') {
    return (
      <StateView
        state="error"
        title="Could not load the invoices"
        description={pages.error?.message}
        action={<Button onClick={pages.reload}>Try again</Button>}
      />
    );
  }
  if (pages.items.length === 0) {
    return (
      <StateView
        state="empty"
        title="No invoices yet"
        description="The first one appears when a paid period starts."
      />
    );
  }
  return (
    <>
      <Card className="overflow-x-auto" tabIndex={0} role="region" aria-label="Invoices">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Invoices, newest first</caption>
          <thead className="border-b border-border bg-surface-muted text-xs font-semibold text-text-muted">
            <tr>
              {['Invoice', 'Issued', 'Due', 'Status'].map((heading) => (
                <th key={heading} scope="col" className="px-4 py-2.5">
                  {heading}
                </th>
              ))}
              <th scope="col" className="px-4 py-2.5 text-right">
                Total
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {pages.items.map((invoice) => (
              <tr key={invoice.invoiceId}>
                <td className="px-4 py-3">
                  <Link
                    href={hrefOf(invoice.invoiceId)}
                    className="font-semibold whitespace-nowrap text-primary underline-offset-2 hover:underline"
                  >
                    {invoice.number}
                  </Link>
                </td>
                <td className="px-4 py-3 whitespace-nowrap">{billingDate(invoice.issuedAt)}</td>
                <td className="px-4 py-3 whitespace-nowrap">{billingDate(invoice.dueAt)}</td>
                <td className="px-4 py-3">
                  <InvoiceBadge invoice={invoice} />
                </td>
                <td className="px-4 py-3 text-right whitespace-nowrap">
                  {money(invoice.totalMinor, invoice.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {pages.error ? (
        <Alert tone="danger" title="Could not load more" className="mt-4">
          {pages.error.message}
        </Alert>
      ) : null}
      {pages.hasMore ? (
        <div className="mt-4 flex justify-center">
          <Button variant="secondary" onClick={pages.loadMore} loading={pages.loadingMore}>
            Load older invoices
          </Button>
        </div>
      ) : null}
    </>
  );
}

function Address({ account }: { account: BillingAccount }) {
  const lines = [
    account.addressLine1,
    account.addressLine2,
    [account.city, account.region, account.postalCode].filter(Boolean).join(', '),
    countryName(account.country),
  ].filter(Boolean);
  return (
    <>
      <p className="font-semibold text-text">{account.legalName}</p>
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {account.taxId ? <p>Tax number: {account.taxId}</p> : null}
    </>
  );
}

/** The invoice as a document. Prints on its own: everything else is hidden on paper. */
export function InvoiceDocument({ invoice }: { invoice: Invoice }) {
  const amount = (value: string) => money(value, invoice.currency);
  return (
    <Card className="p-6 sm:p-10 print:border-0 print:p-0 print:shadow-none">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="text-sm text-text-muted">
          <p className="font-semibold text-text">{invoice.issuerName}</p>
          <p>{invoice.issuerAddress}</p>
          {invoice.issuerTaxId ? <p>Tax number: {invoice.issuerTaxId}</p> : null}
        </div>
        <div className="sm:text-right">
          <p className="text-lg font-bold text-text">{invoice.number}</p>
          <InvoiceBadge invoice={invoice} />
        </div>
      </div>
      <div className="mt-8 grid gap-6 sm:grid-cols-2">
        <div className="text-sm text-text-muted">
          <h2 className="text-xs font-semibold">Billed to</h2>
          <div className="mt-1">
            <Address account={invoice.billTo} />
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-4">
          <Detail label="Issued">{billingDate(invoice.issuedAt)}</Detail>
          <Detail label="Due">{billingDate(invoice.dueAt)}</Detail>
          <Detail label="Period">
            {billingDate(invoice.periodStart)} to {billingDate(invoice.periodEnd)}
          </Detail>
          {invoice.paidAt ? <Detail label="Paid">{billingDate(invoice.paidAt)}</Detail> : null}
        </dl>
      </div>
      <table className="mt-8 w-full text-left text-sm">
        <caption className="sr-only">Charges</caption>
        <thead className="border-b border-border text-xs font-semibold text-text-muted">
          <tr>
            <th scope="col" className="py-2">
              Description
            </th>
            <th scope="col" className="px-4 py-2 text-right">
              Quantity
            </th>
            <th scope="col" className="py-2 text-right">
              Amount
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {invoice.lines.map((line, index) => (
            <tr key={index}>
              <td className="py-3">{line.description}</td>
              <td className="px-4 py-3 text-right">{line.quantity.toLocaleString()}</td>
              <td className="py-3 text-right whitespace-nowrap">{amount(line.amountMinor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="mt-4 ml-auto flex max-w-xs flex-col gap-2 border-t border-border pt-4 text-sm">
        <div className="flex justify-between">
          <dt className="text-text-muted">Subtotal</dt>
          <dd>{amount(invoice.subtotalMinor)}</dd>
        </div>
        {invoice.taxRateBp > 0 ? (
          <div className="flex justify-between">
            <dt className="text-text-muted">
              {invoice.taxLabel || 'Tax'} at {percent(invoice.taxRateBp)}
            </dt>
            <dd>{amount(invoice.taxMinor)}</dd>
          </div>
        ) : null}
        <div className="flex justify-between text-md font-bold">
          <dt>Total</dt>
          <dd>{amount(invoice.totalMinor)}</dd>
        </div>
      </dl>
      {invoice.payments.length > 0 ? (
        <div className="mt-8 text-sm">
          <h2 className="text-xs font-semibold text-text-muted">Payments</h2>
          <ul className="mt-1 flex flex-col gap-1">
            {invoice.payments.map((payment) => (
              <li key={payment.paymentId}>
                {money(payment.amountMinor, payment.currency)} on {billingDate(payment.receivedAt)},{' '}
                {payment.provider === 'manual' ? 'bank transfer' : 'online'}, reference{' '}
                {payment.providerReference}
                {payment.applied ? '' : ' (received after the invoice was closed; refund due)'}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {invoice.status === 'void' ? (
        <p className="mt-8 text-sm text-text-muted">
          This invoice was cancelled and is not payable. Reason: {invoice.voidReason}
        </p>
      ) : null}
    </Card>
  );
}
