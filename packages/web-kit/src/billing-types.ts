/** Billing in the gateway's JSON. Amounts are integer minor units as text. */
export type BillingInterval = 'month' | 'year';

export interface Plan {
  planKey: string;
  name: string;
  description: string;
  status: 'draft' | 'active' | 'retired';
  minSeats: number;
  prices: { currency: string; interval: BillingInterval; unitAmountMinor: string }[];
  entitlementKeys: string[];
}

export interface Subscription {
  planKey: string;
  planName: string;
  currency: string;
  interval: BillingInterval;
  seats: number;
  unitAmountMinor: string;
  status: 'trialing' | 'active' | 'past_due' | 'canceled';
  trialEndsAt: string | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  pendingChange: {
    planKey: string;
    planName: string;
    interval: BillingInterval;
    seats: number;
    unitAmountMinor: string;
  } | null;
  version: number;
}

export interface BillingAccount {
  legalName: string;
  billingEmail: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  taxId: string;
  taxLabel: string;
  taxRateBp: number;
}

export interface Invoice {
  invoiceId: string;
  number: string;
  status: 'open' | 'paid' | 'void';
  currency: string;
  subtotalMinor: string;
  taxLabel: string;
  taxRateBp: number;
  taxMinor: string;
  totalMinor: string;
  periodStart: string;
  periodEnd: string;
  issuedAt: string;
  dueAt: string;
  paidAt: string | null;
  lines: { description: string; quantity: number; amountMinor: string }[];
  payments: {
    paymentId: string;
    provider: 'stripe' | 'manual';
    providerReference: string;
    currency: string;
    amountMinor: string;
    receivedAt: string;
    applied: boolean;
  }[];
  issuerName: string;
  issuerAddress: string;
  issuerTaxId: string;
  billTo: BillingAccount;
  voidReason: string;
}

export interface BillingOverview {
  account: BillingAccount | null;
  subscription: Subscription | null;
  availablePlans: Plan[];
  entitlementKeys: string[];
  onlinePaymentsEnabled: boolean;
  /** Empty when Bloomonn has not set any. */
  transferInstructions: string;
}

export interface ChangeResult {
  subscription: Subscription;
  effective: 'now' | 'renewal';
  dueNowMinor: string;
  renewalMinor: string;
  invoiceId: string;
}
