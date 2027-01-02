import { AppError, createEvent, isBillingCurrency } from '@bloomonn/contracts';
import type { Database, QueryExecutor } from '@bloomonn/db';
import { addToOutbox } from '@bloomonn/messaging';
import type { Logger } from '@bloomonn/observability';
import { getTenantContext, runWithTenantContext } from '@bloomonn/tenant-context';
import {
  billing,
  type AccountRow,
  type InvoiceRow,
  type Issuer,
  type LineRow,
  type PendingChangeValue,
  type PlanRow,
  type SubscriptionRow,
  type SubscriptionValues,
} from './billing.repository.js';
import {
  decideChange,
  mulDiv,
  periodAt,
  taxOn,
  termsTotal,
  withTax,
  type Interval,
  type Terms,
} from './money.js';
import type { PaymentProvider } from './stripe.js';
import { Checks } from './validate.js';

const DAY_MS = 86_400_000;
/** A payment page with less time left than this is replaced rather than handed out again. */
const CHECKOUT_MARGIN_MS = 5 * 60_000;
export const MAX_SEATS = 1_000_000;

export interface BillingSettings {
  cellId: string;
  issuer: Issuer;
  invoicePrefix: string;
  paymentTermsDays: number;
}

const notFound = (what: string) => new AppError('NOT_FOUND', `${what} not found`);

function valuesOf(sub: SubscriptionRow): SubscriptionValues {
  return {
    planKey: sub.plan_key,
    currency: sub.currency,
    interval: sub.billing_interval,
    seats: sub.seats,
    unitAmount: sub.unit_amount_minor,
    status: sub.status,
    trialEndsAt: sub.trial_ends_at,
    anchorAt: sub.anchor_at,
    periodIndex: sub.period_index,
    periodStart: sub.current_period_start,
    periodEnd: sub.current_period_end,
    cancelAtPeriodEnd: sub.cancel_at_period_end,
    pending: sub.pending_change,
    nextActionAt: sub.next_action_at,
  };
}

const seatsText = (seats: number) => `${seats} ${seats === 1 ? 'seat' : 'seats'}`;

async function emit(
  tx: QueryExecutor,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await addToOutbox(tx, createEvent({ eventType, schemaVersion: 1, payload }));
}

/**
 * Subscriptions, invoices and payments of the tenant in context. Every change locks the
 * subscription row first, so people, payments and the billing clock never interleave, and writes
 * its audit event in the same transaction. Rules: ADR-0012.
 */
export class BillingService {
  constructor(
    private readonly db: Database,
    private readonly settings: BillingSettings,
    private readonly provider: PaymentProvider | undefined,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get onlinePayments(): boolean {
    return this.provider !== undefined;
  }

  overview() {
    return this.db.withTenantTransaction(async (tx) => {
      const subscription = await billing.subscription(tx);
      const plans = await billing.listPlans(tx);
      return {
        account: await billing.account(tx),
        subscription,
        availablePlans: subscription
          ? plans
              .filter((plan) => plan.status === 'active')
              .map((plan) => ({
                ...plan,
                prices: plan.prices.filter((price) => price.currency === subscription.currency),
              }))
              .filter((plan) => plan.prices.length > 0)
          : [],
        entitlements: await billing.entitlements(tx, this.now()),
      };
    });
  }

  entitlements(): Promise<string[]> {
    return this.db.withTenantTransaction((tx) => billing.entitlements(tx, this.now()));
  }

  async updateAccount(input: Omit<AccountRow, 'tax_label' | 'tax_rate_bp'>): Promise<AccountRow> {
    const checks = new Checks();
    const account = {
      legal_name: checks.text(input.legal_name, 'legalName', 200),
      billing_email: checks.email(input.billing_email, 'billingEmail'),
      address_line1: checks.text(input.address_line1, 'addressLine1', 200),
      address_line2: checks.text(input.address_line2, 'addressLine2', 200, 0),
      city: checks.text(input.city, 'city', 100),
      region: checks.text(input.region, 'region', 100, 0),
      postal_code: checks.text(input.postal_code, 'postalCode', 20, 0),
      country: checks.country(input.country, 'country'),
      tax_id: checks.text(input.tax_id, 'taxId', 50, 0),
    };
    checks.done();
    return this.db.withTenantTransaction(async (tx) => {
      const before = await billing.account(tx);
      if (!before) throw notFound('Billing account');
      await billing.updateAccount(tx, account);
      const changed = Object.entries(account)
        .filter(([key, value]) => before[key as keyof AccountRow] !== value)
        .map(([key]) => key);
      // Field names only: the values are contact details.
      if (changed.length > 0) await emit(tx, 'billing.account.updated', { changedFields: changed });
      return { ...before, ...account };
    });
  }

  async setTax(label: string, rateBp: number): Promise<AccountRow> {
    const checks = new Checks();
    const text = checks.text(label, 'taxLabel', 30, rateBp > 0 ? 1 : 0);
    checks.that(
      Number.isInteger(rateBp) && rateBp >= 0 && rateBp <= 5000,
      'taxRateBp',
      'Use 0 to 50 percent',
    );
    checks.done();
    return this.db.withTenantTransaction(async (tx) => {
      if ((await billing.setTax(tx, text, rateBp)) === 0) throw notFound('Billing account');
      await emit(tx, 'billing.account.tax_changed', { taxLabel: text, taxRateBp: rateBp });
      const account = await billing.account(tx);
      if (!account) throw notFound('Billing account');
      return account;
    });
  }

  /** Checks a plan choice and returns the plan with its price. */
  async priceFor(
    tx: QueryExecutor,
    choice: { planKey: string; currency: string; interval: Interval; seats: number },
  ): Promise<{ plan: PlanRow; unitAmount: bigint }> {
    const plan = await billing.findPlan(tx, choice.planKey);
    const checks = new Checks();
    checks.that(plan?.status === 'active', 'planKey', 'Choose an active plan');
    checks.that(isBillingCurrency(choice.currency), 'currency', 'Choose a supported currency');
    const price = plan?.prices.find(
      (p) => p.currency === choice.currency && p.interval === choice.interval,
    );
    if (plan?.status === 'active') {
      checks.that(
        price !== undefined,
        'interval',
        `This plan has no ${choice.interval}ly price in ${choice.currency}`,
      );
    }
    this.checkSeats(checks, choice.seats, plan?.min_seats ?? 1);
    checks.done();
    if (!plan || !price) throw new Error('unreachable: checked above');
    return { plan, unitAmount: price.unit_amount_minor };
  }

  private checkSeats(checks: Checks, seats: number, min: number): void {
    checks.that(
      Number.isInteger(seats) && seats >= min && seats <= MAX_SEATS,
      'seats',
      `Choose ${min} to ${MAX_SEATS.toLocaleString('en')} seats`,
    );
  }

  /** First subscription of a tenant. Idempotent: an existing one is left alone. */
  async createSubscription(
    tx: QueryExecutor,
    input: {
      planKey: string;
      currency: string;
      interval: Interval;
      seats: number;
      unitAmount: bigint;
      trialDays: number;
    },
  ): Promise<void> {
    if (await billing.subscriptionForUpdate(tx)) return;
    const now = this.now();
    const trialEnd = new Date(now.getTime() + input.trialDays * DAY_MS);
    const base: SubscriptionValues = {
      ...input,
      status: 'trialing',
      trialEndsAt: trialEnd,
      anchorAt: null,
      periodIndex: 0,
      periodStart: now,
      periodEnd: trialEnd,
      cancelAtPeriodEnd: false,
      pending: null,
      nextActionAt: trialEnd,
    };
    const values = input.trialDays > 0 ? base : this.periodFrom(base, now, 0);
    await billing.insertSubscription(tx, values);
    await emit(tx, 'billing.subscription.created', {
      planKey: input.planKey,
      currency: input.currency,
      interval: input.interval,
      seats: input.seats,
      trialDays: input.trialDays,
    });
    if (input.trialDays === 0) await this.invoicePeriod(tx, values);
  }

  async changeSubscription(input: {
    planKey: string;
    interval: Interval;
    seats: number;
    version: number;
    preview: boolean;
  }) {
    return this.db.withTenantTransaction(async (tx) => {
      const now = this.now();
      const sub = await billing.subscriptionForUpdate(tx);
      if (!sub) throw notFound('Subscription');
      this.checkVersion(sub, input.version);
      const current = {
        planKey: sub.plan_key,
        interval: sub.billing_interval,
        seats: sub.seats,
        unitAmount: sub.unit_amount_minor,
        status: sub.status,
        periodStart: sub.current_period_start,
        periodEnd: sub.current_period_end,
      };
      // Keeping the plan and interval keeps the agreed price, whatever the list price is now.
      const keepsPrice =
        sub.status !== 'canceled' &&
        input.planKey === sub.plan_key &&
        input.interval === sub.billing_interval;
      let planName = sub.plan_name;
      let unitAmount = sub.unit_amount_minor;
      if (keepsPrice) {
        const checks = new Checks();
        const plan = await billing.findPlan(tx, sub.plan_key);
        this.checkSeats(checks, input.seats, plan?.min_seats ?? 1);
        checks.done();
      } else {
        const priced = await this.priceFor(tx, { ...input, currency: sub.currency });
        planName = priced.plan.name;
        unitAmount = priced.unitAmount;
      }
      if (sub.cancel_at_period_end && sub.status !== 'canceled') {
        throw new AppError(
          'FAILED_PRECONDITION',
          'This subscription is set to end. Keep it first, then change it.',
        );
      }
      const next: Terms = {
        planKey: input.planKey,
        interval: input.interval,
        seats: input.seats,
        unitAmount,
      };
      const outcome = decideChange(current, next, now);
      const account = await billing.account(tx);
      if (!account) throw notFound('Billing account');
      const dueNow = outcome.kind === 'renewal' ? 0n : withTax(outcome.amount, account.tax_rate_bp);
      if (dueNow > 0n && (sub.status === 'past_due' || sub.status === 'canceled')) {
        // Checked against invoices, not status: a canceled subscription can still owe money.
        if ((await billing.overdueCount(tx, now)) > 0) {
          throw new AppError('FAILED_PRECONDITION', 'Pay the overdue invoice first');
        }
      }
      const result = {
        effective: outcome.kind === 'renewal' ? ('renewal' as const) : ('now' as const),
        dueNow,
        renewal: withTax(termsTotal(next), account.tax_rate_bp),
        invoiceId: '',
      };
      if (input.preview) return { ...result, subscription: sub };

      const values = valuesOf(sub);
      if (outcome.kind === 'renewal') {
        const pending: PendingChangeValue = {
          planKey: next.planKey,
          interval: next.interval,
          seats: next.seats,
          unitAmountMinor: next.unitAmount.toString(),
        };
        await billing.updateSubscription(tx, { ...values, pending });
      } else {
        const updated: SubscriptionValues = { ...values, ...next, pending: null };
        if (outcome.kind === 'restart') {
          const restarted = this.periodFrom(updated, now, 0);
          await billing.updateSubscription(tx, restarted);
          result.invoiceId = await this.invoicePeriod(tx, restarted);
        } else {
          await billing.updateSubscription(tx, updated);
          if (outcome.amount > 0n) {
            result.invoiceId = await this.issueInvoice(tx, {
              currency: sub.currency,
              periodStart: now,
              periodEnd: sub.current_period_end,
              lines: [
                {
                  description: `${planName}, ${seatsText(next.seats)}: change from ${sub.plan_name}, ${seatsText(sub.seats)}, for ${outcome.left} of ${outcome.total} days`,
                  quantity: 1,
                  amount_minor: outcome.amount,
                },
              ],
            });
          }
        }
      }
      await emit(tx, 'billing.subscription.changed', {
        from: { planKey: sub.plan_key, interval: sub.billing_interval, seats: sub.seats },
        to: { planKey: next.planKey, interval: next.interval, seats: next.seats },
        effective: result.effective,
      });
      const subscription = await billing.subscription(tx);
      if (!subscription) throw notFound('Subscription');
      return { ...result, subscription };
    });
  }

  async setCancellation(cancel: boolean, version: number): Promise<SubscriptionRow> {
    return this.db.withTenantTransaction(async (tx) => {
      const sub = await billing.subscriptionForUpdate(tx);
      if (!sub) throw notFound('Subscription');
      this.checkVersion(sub, version);
      if (sub.status === 'canceled') {
        throw new AppError('FAILED_PRECONDITION', 'This subscription has already ended');
      }
      if (sub.cancel_at_period_end === cancel) return sub;
      await billing.updateSubscription(tx, {
        ...valuesOf(sub),
        cancelAtPeriodEnd: cancel,
        pending: cancel ? null : sub.pending_change,
      });
      await emit(
        tx,
        cancel ? 'billing.subscription.cancel_scheduled' : 'billing.subscription.cancel_withdrawn',
        { endsAt: sub.current_period_end.toISOString() },
      );
      const updated = await billing.subscription(tx);
      if (!updated) throw notFound('Subscription');
      return updated;
    });
  }

  listInvoices(limit: number, before: { at: string; id: string } | undefined) {
    return this.db.withTenantTransaction((tx) =>
      billing.listInvoices(tx, limit, before && { issuedAt: before.at, id: before.id }),
    );
  }

  invoice(id: string) {
    return this.db.withTenantTransaction((tx) => this.invoiceDetail(tx, id));
  }

  private async invoiceDetail(tx: QueryExecutor, id: string) {
    const invoice = await billing.invoice(tx, id);
    if (!invoice) throw notFound('Invoice');
    return {
      invoice,
      lines: await billing.lines(tx, id),
      payments: await billing.payments(tx, id),
    };
  }

  /**
   * A hosted payment page for an open invoice. The invoice row stays locked during the provider
   * call, so two clicks share one page and the invoice cannot be paid twice.
   */
  async createCheckout(invoiceId: string, returnUrl: URL): Promise<string> {
    const provider = this.provider;
    if (!provider) {
      throw new AppError('FAILED_PRECONDITION', 'Online payment is not available yet');
    }
    return this.db.withTenantTransaction(async (tx) => {
      const invoice = await billing.invoice(tx, invoiceId, true);
      if (!invoice) throw notFound('Invoice');
      if (invoice.status !== 'open') {
        throw new AppError('FAILED_PRECONDITION', 'This invoice is not open for payment');
      }
      const now = this.now();
      const existing = await billing.checkout(tx, invoiceId);
      if (existing && existing.expires_at > now) {
        if (existing.expires_at.getTime() - now.getTime() > CHECKOUT_MARGIN_MS) return existing.url;
        if (!(await provider.expireCheckout(existing.session_id))) {
          throw new AppError('CONFLICT', 'A payment for this invoice is being confirmed');
        }
      }
      const url = (result: string) => {
        const target = new URL(returnUrl);
        target.searchParams.set('payment', result);
        return target.toString();
      };
      const page = await provider.createCheckout({
        tenantId: getTenantContext().tenantId,
        invoiceId,
        invoiceNumber: invoice.number,
        currency: invoice.currency,
        amountMinor: invoice.total_minor,
        email: invoice.bill_to.billing_email,
        successUrl: url('done'),
        cancelUrl: url('cancelled'),
      });
      await billing.saveCheckout(tx, invoiceId, { ...page, provider: provider.name });
      return page.url;
    });
  }

  /** Runs without tenant context; the verified event says which invoice was paid. */
  async handleWebhook(payload: Buffer, signature: string, correlationId: string): Promise<void> {
    if (!this.provider) throw notFound('Webhook');
    const payment = this.provider.parseWebhook(payload, signature, this.now());
    if (!payment) return;
    const provider = this.provider.name;
    await runWithTenantContext(
      {
        tenantId: payment.tenantId,
        cellId: this.settings.cellId,
        actor: { type: 'service', id: provider },
        correlationId,
      },
      () =>
        this.db.withTenantTransaction(async (tx) => {
          await billing.subscriptionForUpdate(tx);
          const invoice = await billing.invoice(tx, payment.invoiceId, true);
          if (!invoice) throw notFound('Invoice');
          const applied =
            invoice.status === 'open' &&
            invoice.currency === payment.currency &&
            invoice.total_minor === payment.amountMinor;
          const fresh = await this.settle(tx, invoice, {
            provider,
            reference: payment.reference,
            currency: payment.currency,
            amount: payment.amountMinor,
            receivedAt: payment.receivedAt,
            applied,
          });
          if (fresh && !applied) {
            this.logger.error(
              { invoiceId: payment.invoiceId, reference: payment.reference },
              'payment received for an invoice that was not open for this amount; refund it',
            );
          }
        }),
    );
  }

  /** A bank transfer confirmed by billing staff. Part payments are not accepted. */
  async recordPayment(input: {
    invoiceId: string;
    reference: string;
    amountMinor: bigint;
    receivedAt: Date;
  }) {
    const checks = new Checks();
    const reference = checks.text(input.reference, 'reference', 100, 3);
    checks.that(
      !Number.isNaN(input.receivedAt.getTime()) && input.receivedAt <= this.now(),
      'receivedAt',
      'Use a date that is not in the future',
    );
    checks.done();
    await this.closeCheckout(input.invoiceId);
    return this.db.withTenantTransaction(async (tx) => {
      await billing.subscriptionForUpdate(tx);
      const invoice = await billing.invoice(tx, input.invoiceId, true);
      if (!invoice) throw notFound('Invoice');
      if (invoice.status !== 'open') {
        throw new AppError('FAILED_PRECONDITION', 'This invoice is not open for payment');
      }
      const amount = new Checks();
      amount.that(
        input.amountMinor === invoice.total_minor,
        'amountMinor',
        'The amount must equal the invoice total',
      );
      amount.done();
      const fresh = await this.settle(tx, invoice, {
        provider: 'manual',
        reference,
        currency: invoice.currency,
        amount: input.amountMinor,
        receivedAt: input.receivedAt,
        applied: true,
      });
      if (!fresh) {
        throw new AppError('ALREADY_EXISTS', 'A payment with this reference is already recorded', {
          fieldViolations: [
            { field: 'reference', reason: 'duplicate', description: 'Already recorded' },
          ],
        });
      }
      return this.invoiceDetail(tx, input.invoiceId);
    });
  }

  async voidInvoice(invoiceId: string, reasonText: string) {
    const checks = new Checks();
    const reason = checks.text(reasonText, 'reason', 500, 3);
    checks.done();
    await this.closeCheckout(invoiceId);
    return this.db.withTenantTransaction(async (tx) => {
      await billing.subscriptionForUpdate(tx);
      const invoice = await billing.invoice(tx, invoiceId, true);
      if (!invoice) throw notFound('Invoice');
      if (invoice.status !== 'open') {
        throw new AppError('FAILED_PRECONDITION', 'Only an open invoice can be voided');
      }
      await billing.markVoid(tx, invoiceId, this.now(), reason);
      await emit(tx, 'billing.invoice.voided', { invoiceId, number: invoice.number, reason });
      await this.refreshPastDue(tx);
      return this.invoiceDetail(tx, invoiceId);
    });
  }

  // --- the billing clock -------------------------------------------------------------------------

  /** Moves the subscription past one due date, if it is due. Safe to call at any time. */
  async advance(): Promise<boolean> {
    return this.db.withTenantTransaction(async (tx) => {
      const sub = await billing.subscriptionForUpdate(tx);
      if (!sub?.next_action_at || sub.next_action_at > this.now()) return false;
      await this.nextPeriod(tx, sub, sub.next_action_at);
      return true;
    });
  }

  /**
   * After a suspension: the time away is never billed. A period that ran out meanwhile is followed
   * by a new one starting now.
   */
  async resume(tx: QueryExecutor): Promise<void> {
    const sub = await billing.subscriptionForUpdate(tx);
    const now = this.now();
    if (!sub?.next_action_at || sub.next_action_at > now) return;
    await this.nextPeriod(tx, { ...sub, anchor_at: null }, now);
  }

  async markPastDue(): Promise<void> {
    await this.db.withTenantTransaction(async (tx) => {
      await this.refreshPastDue(tx);
    });
  }

  private async nextPeriod(tx: QueryExecutor, sub: SubscriptionRow, from: Date): Promise<void> {
    const values = valuesOf(sub);
    if (sub.cancel_at_period_end) {
      await billing.updateSubscription(tx, {
        ...values,
        status: 'canceled',
        cancelAtPeriodEnd: false,
        pending: null,
        nextActionAt: null,
      });
      await emit(tx, 'billing.subscription.canceled', { planKey: sub.plan_key });
      return;
    }
    const pending = sub.pending_change;
    const intervalChanged = pending !== null && pending.interval !== sub.billing_interval;
    const next: SubscriptionValues = pending
      ? {
          ...values,
          planKey: pending.planKey,
          interval: pending.interval,
          seats: pending.seats,
          unitAmount: BigInt(pending.unitAmountMinor),
          pending: null,
        }
      : values;
    // A trial's end, a new interval or a resumed subscription starts counting afresh.
    const started =
      sub.anchor_at === null || intervalChanged
        ? this.periodFrom(next, from, 0)
        : this.periodFrom(next, sub.anchor_at, sub.period_index + 1);
    await billing.updateSubscription(tx, started);
    await emit(tx, 'billing.subscription.renewed', {
      planKey: started.planKey,
      interval: started.interval,
      seats: started.seats,
      periodStart: started.periodStart.toISOString(),
      periodEnd: started.periodEnd.toISOString(),
    });
    await this.invoicePeriod(tx, started);
    await this.refreshPastDue(tx);
  }

  private periodFrom(values: SubscriptionValues, anchor: Date, index: number): SubscriptionValues {
    const period = periodAt(anchor, values.interval, index);
    return {
      ...values,
      status: 'active',
      trialEndsAt: null,
      anchorAt: anchor,
      periodIndex: index,
      periodStart: period.start,
      periodEnd: period.end,
      nextActionAt: period.end,
    };
  }

  private async invoicePeriod(tx: QueryExecutor, sub: SubscriptionValues): Promise<string> {
    const plan = await billing.findPlan(tx, sub.planKey);
    const amount = mulDiv(sub.unitAmount, BigInt(sub.seats), 1n);
    if (amount === 0n) return '';
    return this.issueInvoice(tx, {
      currency: sub.currency,
      periodStart: sub.periodStart,
      periodEnd: sub.periodEnd,
      lines: [
        {
          description: `${plan?.name ?? sub.planKey}, per seat, ${sub.interval === 'month' ? 'monthly' : 'yearly'}`,
          quantity: sub.seats,
          amount_minor: amount,
        },
      ],
    });
  }

  private async issueInvoice(
    tx: QueryExecutor,
    input: { currency: string; periodStart: Date; periodEnd: Date; lines: LineRow[] },
  ): Promise<string> {
    const account = await billing.account(tx);
    if (!account) throw notFound('Billing account');
    const now = this.now();
    const subtotal = input.lines.reduce((sum, line) => sum + line.amount_minor, 0n);
    const number = await billing.nextInvoiceNumber(
      tx,
      this.settings.invoicePrefix,
      now.getUTCFullYear(),
    );
    const dueAt = new Date(now.getTime() + this.settings.paymentTermsDays * DAY_MS);
    const invoiceId = await billing.insertInvoice(tx, {
      ...input,
      number,
      subtotal,
      taxLabel: account.tax_label,
      taxRateBp: account.tax_rate_bp,
      tax: taxOn(subtotal, account.tax_rate_bp),
      issuer: this.settings.issuer,
      billTo: account,
      issuedAt: now,
      dueAt,
    });
    await emit(tx, 'billing.invoice.issued', {
      invoiceId,
      number,
      currency: input.currency,
      totalMinor: withTax(subtotal, account.tax_rate_bp).toString(),
      dueAt: dueAt.toISOString(),
    });
    return invoiceId;
  }

  /** Records the money and, when it fits the invoice, closes it. False for a repeat. */
  private async settle(
    tx: QueryExecutor,
    invoice: InvoiceRow,
    payment: {
      provider: string;
      reference: string;
      currency: string;
      amount: bigint;
      receivedAt: Date;
      applied: boolean;
    },
  ): Promise<boolean> {
    const { actor } = getTenantContext();
    const fresh = await billing.insertPayment(tx, {
      ...payment,
      invoiceId: invoice.invoice_id,
      by: `${actor.type}:${actor.id}`,
    });
    if (!fresh) return false;
    await emit(tx, 'billing.payment.recorded', {
      invoiceId: invoice.invoice_id,
      provider: payment.provider,
      currency: payment.currency,
      amountMinor: payment.amount.toString(),
      applied: payment.applied,
    });
    if (payment.applied) {
      await billing.markPaid(tx, invoice.invoice_id, this.now());
      await emit(tx, 'billing.invoice.paid', {
        invoiceId: invoice.invoice_id,
        number: invoice.number,
      });
      await this.refreshPastDue(tx);
    }
    return true;
  }

  /** Keeps active and past_due in step with the tenant's overdue invoices. */
  private async refreshPastDue(tx: QueryExecutor): Promise<void> {
    const sub = await billing.subscriptionForUpdate(tx);
    if (!sub || (sub.status !== 'active' && sub.status !== 'past_due')) return;
    const overdue = (await billing.overdueCount(tx, this.now())) > 0;
    const status = overdue ? 'past_due' : 'active';
    if (status === sub.status) return;
    await billing.updateSubscription(tx, { ...valuesOf(sub), status });
    await emit(
      tx,
      overdue ? 'billing.subscription.past_due' : 'billing.subscription.recovered',
      {},
    );
  }

  /** Closes a live payment page before the invoice is settled or voided another way. */
  private async closeCheckout(invoiceId: string): Promise<void> {
    const provider = this.provider;
    if (!provider) return;
    await this.db.withTenantTransaction(async (tx) => {
      // The lock keeps a new page from opening while this one closes.
      if (!(await billing.invoice(tx, invoiceId, true))) return;
      const page = await billing.checkout(tx, invoiceId);
      if (!page) return;
      if (page.expires_at > this.now() && !(await provider.expireCheckout(page.session_id))) {
        throw new AppError('CONFLICT', 'An online payment for this invoice is being confirmed');
      }
      await billing.removeCheckout(tx, invoiceId);
    });
  }

  private checkVersion(sub: SubscriptionRow, version: number): void {
    if (sub.version !== version) {
      throw new AppError(
        'CONFLICT',
        'The subscription changed since you opened it. Reload and try again.',
      );
    }
  }
}
