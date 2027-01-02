import { AppError } from '@bloomonn/contracts';
import {
  BillingInterval,
  InvoiceStatus,
  SubscriptionStatus,
  type BillingAccount,
  type Invoice,
  type Plan,
  type Subscription,
} from '@bloomonn/contracts/gen/platform/billing/v1/billing';
import type {
  AccountRow,
  InvoiceRow,
  LineRow,
  PaymentRow,
  PlanRow,
  SubscriptionRow,
} from './billing.repository.js';
import type { Interval } from './money.js';

/** Conversions between database rows and protobuf messages. */

const iso = (date: Date | null | undefined) => date?.toISOString() ?? '';

const intervalToProto: Record<Interval, BillingInterval> = {
  month: BillingInterval.BILLING_INTERVAL_MONTH,
  year: BillingInterval.BILLING_INTERVAL_YEAR,
};

export function intervalFromProto(value: BillingInterval): Interval {
  if (value === BillingInterval.BILLING_INTERVAL_MONTH) return 'month';
  if (value === BillingInterval.BILLING_INTERVAL_YEAR) return 'year';
  throw invalid('interval', 'Choose monthly or yearly billing');
}

export const subscriptionStatusToProto: Record<SubscriptionRow['status'], SubscriptionStatus> = {
  trialing: SubscriptionStatus.SUBSCRIPTION_STATUS_TRIALING,
  active: SubscriptionStatus.SUBSCRIPTION_STATUS_ACTIVE,
  past_due: SubscriptionStatus.SUBSCRIPTION_STATUS_PAST_DUE,
  canceled: SubscriptionStatus.SUBSCRIPTION_STATUS_CANCELED,
};

const invoiceStatusToProto: Record<InvoiceRow['status'], InvoiceStatus> = {
  open: InvoiceStatus.INVOICE_STATUS_OPEN,
  paid: InvoiceStatus.INVOICE_STATUS_PAID,
  void: InvoiceStatus.INVOICE_STATUS_VOID,
};

export function invalid(field: string, description: string): AppError {
  return new AppError('INVALID_ARGUMENT', 'Check the highlighted fields', {
    fieldViolations: [{ field, reason: 'invalid', description }],
  });
}

/** int64 fields arrive as decimal strings. */
export function amountFromProto(value: string, field: string): bigint {
  if (!/^\d{1,18}$/.test(value)) throw invalid(field, 'Enter an amount of zero or more');
  return BigInt(value);
}

export function pageSize(requested: number): number {
  return requested > 0 ? Math.min(requested, 100) : 25;
}

export function accountMessage(row: AccountRow): BillingAccount {
  return {
    legalName: row.legal_name,
    billingEmail: row.billing_email,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    city: row.city,
    region: row.region,
    postalCode: row.postal_code,
    country: row.country,
    taxId: row.tax_id,
    taxLabel: row.tax_label,
    taxRateBp: row.tax_rate_bp,
  };
}

export function planMessage(row: PlanRow): Plan {
  return {
    planKey: row.plan_key,
    name: row.name,
    description: row.description,
    status: row.status,
    minSeats: row.min_seats,
    prices: row.prices.map((price) => ({
      currency: price.currency,
      interval: intervalToProto[price.interval],
      unitAmountMinor: price.unit_amount_minor.toString(),
    })),
    entitlementKeys: row.entitlement_keys,
  };
}

export function subscriptionMessage(row: SubscriptionRow): Subscription {
  const pending = row.pending_change;
  return {
    planKey: row.plan_key,
    planName: row.plan_name,
    currency: row.currency,
    interval: intervalToProto[row.billing_interval],
    seats: row.seats,
    unitAmountMinor: row.unit_amount_minor.toString(),
    status: subscriptionStatusToProto[row.status],
    trialEndsAt: iso(row.trial_ends_at),
    currentPeriodStart: iso(row.current_period_start),
    currentPeriodEnd: iso(row.current_period_end),
    cancelAtPeriodEnd: row.cancel_at_period_end,
    pendingChange: pending
      ? {
          planKey: pending.planKey,
          planName: row.pending_plan_name ?? pending.planKey,
          interval: intervalToProto[pending.interval],
          seats: pending.seats,
          unitAmountMinor: pending.unitAmountMinor,
        }
      : undefined,
    version: row.version,
  };
}

export function invoiceMessage(
  row: InvoiceRow,
  lines: readonly LineRow[] = [],
  payments: readonly PaymentRow[] = [],
): Invoice {
  return {
    invoiceId: row.invoice_id,
    number: row.number,
    status: invoiceStatusToProto[row.status],
    currency: row.currency,
    subtotalMinor: row.subtotal_minor.toString(),
    taxLabel: row.tax_label,
    taxRateBp: row.tax_rate_bp,
    taxMinor: row.tax_minor.toString(),
    totalMinor: row.total_minor.toString(),
    periodStart: iso(row.period_start),
    periodEnd: iso(row.period_end),
    issuedAt: iso(row.issued_at),
    dueAt: iso(row.due_at),
    paidAt: iso(row.paid_at),
    lines: lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      amountMinor: line.amount_minor.toString(),
    })),
    payments: payments.map((payment) => ({
      paymentId: payment.payment_id,
      provider: payment.provider,
      providerReference: payment.provider_reference,
      currency: payment.currency,
      amountMinor: payment.amount_minor.toString(),
      receivedAt: iso(payment.received_at),
      applied: payment.applied,
    })),
    issuerName: row.issuer.name,
    issuerAddress: row.issuer.address,
    issuerTaxId: row.issuer.taxId,
    billTo: accountMessage(row.bill_to),
    voidReason: row.void_reason ?? '',
  };
}
