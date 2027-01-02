import { z } from 'zod';
import { sql, type Database, type QueryExecutor } from '@bloomonn/db';
import { getTenantContext } from '@bloomonn/tenant-context';
import type { Interval } from './money.js';

/** Billing queries. Each takes the caller's transaction; tenant tables are filtered by RLS. */

const bigint = z.union([z.string(), z.number()]).transform((value) => BigInt(value));
const interval = z.enum(['month', 'year']);

export const planRow = z.object({
  plan_key: z.string(),
  name: z.string(),
  description: z.string(),
  status: z.enum(['draft', 'active', 'retired']),
  min_seats: z.number().int(),
  prices: z.array(z.object({ currency: z.string(), interval, unit_amount_minor: bigint })),
  entitlement_keys: z.array(z.string()),
});
export type PlanRow = z.infer<typeof planRow>;

export const accountRow = z.object({
  legal_name: z.string(),
  billing_email: z.string(),
  address_line1: z.string(),
  address_line2: z.string(),
  city: z.string(),
  region: z.string(),
  postal_code: z.string(),
  country: z.string(),
  tax_id: z.string(),
  tax_label: z.string(),
  tax_rate_bp: z.number().int(),
});
export type AccountRow = z.infer<typeof accountRow>;

export const pendingChangeSchema = z.object({
  planKey: z.string(),
  interval,
  seats: z.number().int(),
  unitAmountMinor: z.string(),
});
export type PendingChangeValue = z.infer<typeof pendingChangeSchema>;

export const subscriptionRow = z.object({
  plan_key: z.string(),
  plan_name: z.string(),
  currency: z.string(),
  billing_interval: interval,
  seats: z.number().int(),
  unit_amount_minor: bigint,
  status: z.enum(['trialing', 'active', 'past_due', 'canceled']),
  trial_ends_at: z.date().nullable(),
  anchor_at: z.date().nullable(),
  period_index: z.number().int(),
  current_period_start: z.date(),
  current_period_end: z.date(),
  cancel_at_period_end: z.boolean(),
  pending_change: pendingChangeSchema.nullable(),
  pending_plan_name: z.string().nullable(),
  next_action_at: z.date().nullable(),
  version: z.number().int(),
});
export type SubscriptionRow = z.infer<typeof subscriptionRow>;

const issuerSchema = z.object({ name: z.string(), address: z.string(), taxId: z.string() });
export type Issuer = z.infer<typeof issuerSchema>;

export const invoiceRow = z.object({
  invoice_id: z.string(),
  number: z.string(),
  status: z.enum(['open', 'paid', 'void']),
  currency: z.string(),
  subtotal_minor: bigint,
  tax_label: z.string(),
  tax_rate_bp: z.number().int(),
  tax_minor: bigint,
  total_minor: bigint,
  period_start: z.date(),
  period_end: z.date(),
  issuer: issuerSchema,
  bill_to: accountRow,
  issued_at: z.date(),
  due_at: z.date(),
  paid_at: z.date().nullable(),
  void_reason: z.string().nullable(),
});
export type InvoiceRow = z.infer<typeof invoiceRow>;

const lineRow = z.object({
  description: z.string(),
  quantity: z.number().int(),
  amount_minor: bigint,
});
export type LineRow = z.infer<typeof lineRow>;

const paymentRow = z.object({
  payment_id: z.string(),
  provider: z.string(),
  provider_reference: z.string(),
  currency: z.string(),
  amount_minor: bigint,
  received_at: z.date(),
  applied: z.boolean(),
});
export type PaymentRow = z.infer<typeof paymentRow>;

const checkoutRow = z.object({ session_id: z.string(), url: z.string(), expires_at: z.date() });
const keyRow = z.object({ entitlement_key: z.string() });
const overrideRow = z.object({
  entitlement_key: z.string(),
  enabled: z.boolean(),
  reason: z.string(),
  expires_at: z.date().nullable(),
});

const planColumns = sql`p.plan_key, p.name, p.description, p.status, p.min_seats,
  coalesce((SELECT json_agg(json_build_object('currency', pp.currency, 'interval', pp.billing_interval,
                                              'unit_amount_minor', pp.unit_amount_minor::text)
                            ORDER BY pp.currency, pp.billing_interval)
              FROM plan_prices pp WHERE pp.plan_key = p.plan_key), '[]') AS prices,
  coalesce((SELECT json_agg(pe.entitlement_key ORDER BY pe.entitlement_key)
              FROM plan_entitlements pe WHERE pe.plan_key = p.plan_key), '[]') AS entitlement_keys`;

const subscriptionColumns = sql`s.plan_key, p.name AS plan_name, s.currency, s.billing_interval, s.seats,
  s.unit_amount_minor, s.status, s.trial_ends_at, s.anchor_at, s.period_index, s.current_period_start,
  s.current_period_end, s.cancel_at_period_end, s.pending_change,
  (SELECT pp.name FROM plans pp WHERE pp.plan_key = s.pending_change->>'planKey') AS pending_plan_name,
  s.next_action_at, s.version`;

const invoiceColumns = sql`invoice_id::text, number, status, currency, subtotal_minor, tax_label, tax_rate_bp,
  tax_minor, total_minor, period_start, period_end, issuer, bill_to, issued_at, due_at, paid_at, void_reason`;

const tenantId = () => getTenantContext().tenantId;

export interface SubscriptionValues {
  planKey: string;
  currency: string;
  interval: Interval;
  seats: number;
  unitAmount: bigint;
  status: SubscriptionRow['status'];
  trialEndsAt: Date | null;
  anchorAt: Date | null;
  periodIndex: number;
  periodStart: Date;
  periodEnd: Date;
  cancelAtPeriodEnd: boolean;
  pending: PendingChangeValue | null;
  nextActionAt: Date | null;
}

export const billing = {
  listPlans(tx: QueryExecutor): Promise<PlanRow[]> {
    return tx.many(
      planRow,
      sql`SELECT ${planColumns} FROM plans p ORDER BY p.created_at, p.plan_key`,
    );
  },

  findPlan(tx: QueryExecutor, planKey: string): Promise<PlanRow | undefined> {
    return tx.maybeOne(
      planRow,
      sql`SELECT ${planColumns} FROM plans p WHERE p.plan_key = ${planKey}`,
    );
  },

  async savePlan(tx: QueryExecutor, plan: PlanRow): Promise<void> {
    await tx.execute(sql`
      INSERT INTO plans (plan_key, name, description, status, min_seats)
      VALUES (${plan.plan_key}, ${plan.name}, ${plan.description}, ${plan.status}, ${plan.min_seats})
      ON CONFLICT (plan_key) DO UPDATE
        SET name = EXCLUDED.name, description = EXCLUDED.description, status = EXCLUDED.status,
            min_seats = EXCLUDED.min_seats`);
    await tx.execute(sql`DELETE FROM plan_prices WHERE plan_key = ${plan.plan_key}`);
    for (const price of plan.prices) {
      await tx.execute(sql`
        INSERT INTO plan_prices (plan_key, currency, billing_interval, unit_amount_minor)
        VALUES (${plan.plan_key}, ${price.currency}, ${price.interval}, ${price.unit_amount_minor.toString()})`);
    }
    await tx.execute(sql`DELETE FROM plan_entitlements WHERE plan_key = ${plan.plan_key}`);
    await tx.execute(sql`
      INSERT INTO plan_entitlements (plan_key, entitlement_key)
      SELECT ${plan.plan_key}, key FROM unnest(${plan.entitlement_keys}::text[]) AS key`);
  },

  account(tx: QueryExecutor): Promise<AccountRow | undefined> {
    return tx.maybeOne(
      accountRow,
      sql`SELECT legal_name, billing_email, address_line1, address_line2, city, region, postal_code,
                 country, tax_id, tax_label, tax_rate_bp
            FROM billing_accounts WHERE tenant_id = ${tenantId()}`,
    );
  },

  async createAccount(
    tx: QueryExecutor,
    input: { legalName: string; email: string; country: string },
  ): Promise<void> {
    await tx.execute(sql`
      INSERT INTO billing_accounts (tenant_id, legal_name, billing_email, country)
      VALUES (${tenantId()}, ${input.legalName}, ${input.email}, ${input.country})
      ON CONFLICT (tenant_id) DO NOTHING`);
  },

  updateAccount(
    tx: QueryExecutor,
    a: Omit<AccountRow, 'tax_label' | 'tax_rate_bp'>,
  ): Promise<number> {
    return tx.execute(sql`
      UPDATE billing_accounts
         SET legal_name = ${a.legal_name}, billing_email = ${a.billing_email},
             address_line1 = ${a.address_line1}, address_line2 = ${a.address_line2}, city = ${a.city},
             region = ${a.region}, postal_code = ${a.postal_code}, country = ${a.country},
             tax_id = ${a.tax_id}
       WHERE tenant_id = ${tenantId()}`);
  },

  setTax(tx: QueryExecutor, label: string, rateBp: number): Promise<number> {
    return tx.execute(sql`
      UPDATE billing_accounts SET tax_label = ${label}, tax_rate_bp = ${rateBp}
       WHERE tenant_id = ${tenantId()}`);
  },

  subscription(tx: QueryExecutor): Promise<SubscriptionRow | undefined> {
    return tx.maybeOne(
      subscriptionRow,
      sql`SELECT ${subscriptionColumns} FROM subscriptions s JOIN plans p ON p.plan_key = s.plan_key
           WHERE s.tenant_id = ${tenantId()}`,
    );
  },

  /** Locks the row, so changes, payments and the billing clock take turns. */
  subscriptionForUpdate(tx: QueryExecutor): Promise<SubscriptionRow | undefined> {
    return tx.maybeOne(
      subscriptionRow,
      sql`SELECT ${subscriptionColumns} FROM subscriptions s JOIN plans p ON p.plan_key = s.plan_key
           WHERE s.tenant_id = ${tenantId()} FOR UPDATE OF s`,
    );
  },

  async insertSubscription(tx: QueryExecutor, v: SubscriptionValues): Promise<void> {
    await tx.execute(sql`
      INSERT INTO subscriptions (tenant_id, plan_key, currency, billing_interval, seats, unit_amount_minor,
        status, trial_ends_at, anchor_at, period_index, current_period_start, current_period_end,
        cancel_at_period_end, pending_change, next_action_at)
      VALUES (${tenantId()}, ${v.planKey}, ${v.currency}, ${v.interval}, ${v.seats}, ${v.unitAmount.toString()},
        ${v.status}, ${v.trialEndsAt}, ${v.anchorAt}, ${v.periodIndex}, ${v.periodStart}, ${v.periodEnd},
        ${v.cancelAtPeriodEnd}, ${v.pending ? JSON.stringify(v.pending) : null}::jsonb, ${v.nextActionAt})`);
  },

  async updateSubscription(tx: QueryExecutor, v: SubscriptionValues): Promise<void> {
    await tx.execute(sql`
      UPDATE subscriptions
         SET plan_key = ${v.planKey}, billing_interval = ${v.interval}, seats = ${v.seats},
             unit_amount_minor = ${v.unitAmount.toString()}, status = ${v.status},
             trial_ends_at = ${v.trialEndsAt}, anchor_at = ${v.anchorAt}, period_index = ${v.periodIndex},
             current_period_start = ${v.periodStart}, current_period_end = ${v.periodEnd},
             cancel_at_period_end = ${v.cancelAtPeriodEnd},
             pending_change = ${v.pending ? JSON.stringify(v.pending) : null}::jsonb,
             next_action_at = ${v.nextActionAt}, version = version + 1
       WHERE tenant_id = ${tenantId()}`);
  },

  async entitlements(tx: QueryExecutor, now: Date): Promise<string[]> {
    const rows = await tx.many(
      keyRow,
      sql`WITH live AS (
            SELECT entitlement_key, enabled FROM entitlement_overrides
             WHERE tenant_id = ${tenantId()} AND (expires_at IS NULL OR expires_at > ${now})
          )
          SELECT pe.entitlement_key
            FROM subscriptions s JOIN plan_entitlements pe ON pe.plan_key = s.plan_key
           WHERE s.tenant_id = ${tenantId()} AND s.status <> 'canceled'
             AND NOT EXISTS (SELECT 1 FROM live WHERE live.entitlement_key = pe.entitlement_key AND NOT live.enabled)
          UNION
          SELECT entitlement_key FROM live WHERE enabled
          ORDER BY 1`,
    );
    return rows.map((row) => row.entitlement_key);
  },

  overrides(tx: QueryExecutor) {
    return tx.many(
      overrideRow,
      sql`SELECT entitlement_key, enabled, reason, expires_at FROM entitlement_overrides
           WHERE tenant_id = ${tenantId()} ORDER BY entitlement_key`,
    );
  },

  async setOverride(
    tx: QueryExecutor,
    o: { key: string; enabled: boolean; reason: string; expiresAt: Date | null; by: string },
  ): Promise<void> {
    await tx.execute(sql`
      INSERT INTO entitlement_overrides (tenant_id, entitlement_key, enabled, reason, expires_at, created_by)
      VALUES (${tenantId()}, ${o.key}, ${o.enabled}, ${o.reason}, ${o.expiresAt}, ${o.by})
      ON CONFLICT (tenant_id, entitlement_key) DO UPDATE
        SET enabled = EXCLUDED.enabled, reason = EXCLUDED.reason, expires_at = EXCLUDED.expires_at,
            created_by = EXCLUDED.created_by, created_at = now()`);
  },

  removeOverride(tx: QueryExecutor, key: string): Promise<number> {
    return tx.execute(
      sql`DELETE FROM entitlement_overrides WHERE tenant_id = ${tenantId()} AND entitlement_key = ${key}`,
    );
  },

  /** Next number in the series. The row lock lasts until commit, so numbers have no gaps. */
  async nextInvoiceNumber(tx: QueryExecutor, prefix: string, year: number): Promise<string> {
    const series = `${prefix}-${year}`;
    const row = await tx.one(
      z.object({ last_number: bigint }),
      sql`INSERT INTO invoice_counters (series, last_number) VALUES (${series}, 1)
          ON CONFLICT (series) DO UPDATE SET last_number = invoice_counters.last_number + 1
          RETURNING last_number`,
    );
    return `${series}-${row.last_number.toString().padStart(6, '0')}`;
  },

  async insertInvoice(
    tx: QueryExecutor,
    i: {
      number: string;
      currency: string;
      subtotal: bigint;
      taxLabel: string;
      taxRateBp: number;
      tax: bigint;
      periodStart: Date;
      periodEnd: Date;
      issuer: Issuer;
      billTo: AccountRow;
      issuedAt: Date;
      dueAt: Date;
      lines: readonly LineRow[];
    },
  ): Promise<string> {
    const { invoice_id: id } = await tx.one(
      z.object({ invoice_id: z.string() }),
      sql`INSERT INTO invoices (tenant_id, number, currency, subtotal_minor, tax_label, tax_rate_bp, tax_minor,
                                total_minor, period_start, period_end, issuer, bill_to, issued_at, due_at)
          VALUES (${tenantId()}, ${i.number}, ${i.currency}, ${i.subtotal.toString()}, ${i.taxLabel},
                  ${i.taxRateBp}, ${i.tax.toString()}, ${(i.subtotal + i.tax).toString()}, ${i.periodStart},
                  ${i.periodEnd}, ${JSON.stringify(i.issuer)}::jsonb, ${JSON.stringify(i.billTo)}::jsonb,
                  ${i.issuedAt}, ${i.dueAt})
          RETURNING invoice_id::text`,
    );
    for (const [index, line] of i.lines.entries()) {
      await tx.execute(sql`
        INSERT INTO invoice_lines (tenant_id, invoice_id, line_no, description, quantity, amount_minor)
        VALUES (${tenantId()}, ${id}, ${index + 1}, ${line.description}, ${line.quantity}, ${line.amount_minor.toString()})`);
    }
    return id;
  },

  /** Keyset on (issued_at, invoice_id), newest first: uses invoices_tenant_issued_idx. */
  listInvoices(
    tx: QueryExecutor,
    limit: number,
    before: { issuedAt: string; id: string } | undefined,
  ): Promise<InvoiceRow[]> {
    const after = before
      ? sql`AND (issued_at, invoice_id) < (${before.issuedAt}::timestamptz, ${before.id}::uuid)`
      : sql``;
    return tx.many(
      invoiceRow,
      sql`SELECT ${invoiceColumns} FROM invoices WHERE tenant_id = ${tenantId()} ${after}
           ORDER BY issued_at DESC, invoice_id DESC LIMIT ${limit}`,
    );
  },

  invoice(tx: QueryExecutor, id: string, lock = false): Promise<InvoiceRow | undefined> {
    return tx.maybeOne(
      invoiceRow,
      sql`SELECT ${invoiceColumns} FROM invoices WHERE tenant_id = ${tenantId()} AND invoice_id = ${id}
          ${lock ? sql`FOR UPDATE` : sql``}`,
    );
  },

  lines(tx: QueryExecutor, id: string): Promise<LineRow[]> {
    return tx.many(
      lineRow,
      sql`SELECT description, quantity, amount_minor FROM invoice_lines
           WHERE tenant_id = ${tenantId()} AND invoice_id = ${id} ORDER BY line_no`,
    );
  },

  payments(tx: QueryExecutor, id: string): Promise<PaymentRow[]> {
    return tx.many(
      paymentRow,
      sql`SELECT payment_id::text, provider, provider_reference, currency, amount_minor, received_at, applied
            FROM payments WHERE tenant_id = ${tenantId()} AND invoice_id = ${id} ORDER BY created_at`,
    );
  },

  /** False when this provider reference is already recorded. */
  async insertPayment(
    tx: QueryExecutor,
    p: {
      invoiceId: string;
      provider: string;
      reference: string;
      currency: string;
      amount: bigint;
      receivedAt: Date;
      applied: boolean;
      by: string;
    },
  ): Promise<boolean> {
    const inserted = await tx.execute(sql`
      INSERT INTO payments (tenant_id, invoice_id, provider, provider_reference, currency, amount_minor,
                            received_at, applied, recorded_by)
      VALUES (${tenantId()}, ${p.invoiceId}, ${p.provider}, ${p.reference}, ${p.currency},
              ${p.amount.toString()}, ${p.receivedAt}, ${p.applied}, ${p.by})
      ON CONFLICT (provider, provider_reference) DO NOTHING`);
    return inserted === 1;
  },

  async markPaid(tx: QueryExecutor, id: string, at: Date): Promise<void> {
    await tx.execute(sql`
      UPDATE invoices SET status = 'paid', paid_at = ${at}
       WHERE tenant_id = ${tenantId()} AND invoice_id = ${id} AND status = 'open'`);
  },

  async markVoid(tx: QueryExecutor, id: string, at: Date, reason: string): Promise<void> {
    await tx.execute(sql`
      UPDATE invoices SET status = 'void', voided_at = ${at}, void_reason = ${reason}
       WHERE tenant_id = ${tenantId()} AND invoice_id = ${id} AND status = 'open'`);
  },

  async overdueCount(tx: QueryExecutor, now: Date): Promise<number> {
    const row = await tx.one(
      z.object({ count: z.number().int() }),
      sql`SELECT count(*)::int AS count FROM invoices
           WHERE tenant_id = ${tenantId()} AND status = 'open' AND due_at < ${now}`,
    );
    return row.count;
  },

  checkout(tx: QueryExecutor, invoiceId: string) {
    return tx.maybeOne(
      checkoutRow,
      sql`SELECT session_id, url, expires_at FROM invoice_checkouts
           WHERE tenant_id = ${tenantId()} AND invoice_id = ${invoiceId}`,
    );
  },

  async saveCheckout(
    tx: QueryExecutor,
    invoiceId: string,
    page: { provider: string; sessionId: string; url: string; expiresAt: Date },
  ): Promise<void> {
    await tx.execute(sql`
      INSERT INTO invoice_checkouts (tenant_id, invoice_id, provider, session_id, url, expires_at)
      VALUES (${tenantId()}, ${invoiceId}, ${page.provider}, ${page.sessionId}, ${page.url}, ${page.expiresAt})
      ON CONFLICT (tenant_id, invoice_id) DO UPDATE
        SET provider = EXCLUDED.provider, session_id = EXCLUDED.session_id, url = EXCLUDED.url,
            expires_at = EXCLUDED.expires_at`);
  },

  async removeCheckout(tx: QueryExecutor, invoiceId: string): Promise<void> {
    await tx.execute(
      sql`DELETE FROM invoice_checkouts WHERE tenant_id = ${tenantId()} AND invoice_id = ${invoiceId}`,
    );
  },
};

/**
 * Reads across tenants for the operator console and the billing clock. Only SELECT works here: the
 * platform_read policies allow nothing else, and only on subscriptions and invoices.
 */
export function readAcrossTenants<T>(
  db: Database,
  fn: (tx: QueryExecutor) => Promise<T>,
): Promise<T> {
  return db.withPlatformTransaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.platform_read', 'on', true)`);
    return fn(tx);
  });
}
