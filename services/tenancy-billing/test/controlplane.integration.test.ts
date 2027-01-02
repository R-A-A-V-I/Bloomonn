/**
 * The whole life of an organisation through the real gRPC service, PostgreSQL and Kafka: set-up with
 * failures and retries, suspension, renewals, payments and row-level security. Identity, email and
 * Stripe's API are replaced at their network edge; time is a clock the tests move.
 * Needs TEST_DB_OWNER_URL, TEST_DB_APP_URL and TEST_KAFKA_BROKERS (see ci.yml).
 */
import 'reflect-metadata';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@bloomonn/contracts';
import { findRowLevelSecurityViolations, Migrator } from '@bloomonn/db';
import type { EmailMessage } from '@bloomonn/email';
import { GrpcUpstream } from '@bloomonn/grpc';
import { createLogger } from '@bloomonn/observability';
import { loadConfig } from '@bloomonn/service-kit';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { tenancyEnvSchema } from '../src/config.js';
import { createTenancyService, type TenancyRuntime } from '../src/server.js';
import { StripeProvider } from '../src/stripe.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const ownerUrl = required('TEST_DB_OWNER_URL');
const appUrl = required('TEST_DB_APP_URL');
const suffix = randomBytes(4).toString('hex');
const CELL = `cell-${suffix}`;
const OPERATOR = randomUUID();
const OWNER_USER = randomUUID();
const WEBHOOK_SECRET = `unit-${suffix}`;
const DAY = 86_400_000;
const plans = { starter: `starter_${suffix}`, growth: `growth_${suffix}` };

let now = new Date();
const tomorrow = (days: number) => new Date(now.getTime() + days * DAY);

const identity = {
  failures: [] as Error[],
  provisioned: 0,
  welcomed: [] as { name: string; url: string }[],
  async provisionAccess() {
    const failure = this.failures.shift();
    if (failure) throw failure;
    this.provisioned += 1;
    return { ownerUserId: OWNER_USER };
  },
  async sendWelcome(_user: string, name: string, url: string) {
    this.welcomed.push({ name, url });
  },
};
const mail = {
  sent: [] as EmailMessage[],
  fail: false,
  async send(message: EmailMessage) {
    if (this.fail) throw new Error('mail server down');
    this.sent.push(message);
  },
};
const stripeCalls: { path: string; form: URLSearchParams }[] = [];

let stripeApi: Server;
let service: TenancyRuntime;
let registry: GrpcUpstream;
let billing: GrpcUpstream;
let control: GrpcUpstream;
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });

interface Tenant {
  tenantId: string;
  slug: string;
  status: string;
}
interface Subscription {
  planKey: string;
  seats: number;
  status: string;
  version: number;
  unitAmountMinor: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  pendingChange?: { seats: number };
}
interface Invoice {
  invoiceId: string;
  number: string;
  status: string;
  subtotalMinor: string;
  taxMinor: string;
  totalMinor: string;
  payments: { applied: boolean; provider: string }[];
}

const as = <T>(tenantId: string, actorId: string, fn: () => Promise<T>) =>
  runWithTenantContext(
    {
      tenantId,
      cellId: CELL,
      actor: { type: 'user', id: actorId },
      correlationId: randomUUID(),
    },
    fn,
  );
const asOperator = <T>(tenantId: string, fn: () => Promise<T>) =>
  as(tenantId, `operator:${OPERATOR}`, fn);
const asOwner = <T>(tenantId: string, fn: () => Promise<T>) => as(tenantId, OWNER_USER, fn);

const request = (slug: string, over: Record<string, unknown> = {}) => ({
  operatorId: OPERATOR,
  idempotencyKey: randomUUID(),
  slug: `${slug}-${suffix}`,
  displayName: `Org ${slug}`,
  defaultDataRegion: 'ap-south-1',
  ownerEmail: `owner@${slug}.example`,
  ownerName: 'Test Owner',
  planKey: plans.starter,
  currency: 'INR',
  interval: 'BILLING_INTERVAL_MONTH',
  seats: 10,
  trialDays: 0,
  country: 'IN',
  ...over,
});

const provision = async (body: object) =>
  (await control.unary<{ tenant: Tenant }>('provisionTenant', body)).tenant;
const overview = (tenantId: string) =>
  asOwner(tenantId, () =>
    billing.unary<{ subscription: Subscription; entitlementKeys: string[] }>(
      'getBillingOverview',
      {},
    ),
  );
const invoices = async (tenantId: string) =>
  (await asOwner(tenantId, () => billing.unary<{ invoices: Invoice[] }>('listInvoices', {})))
    .invoices;
const detail = (tenantId: string) =>
  asOperator(tenantId, () =>
    control.unary<{
      tenant: Tenant;
      provisioning: {
        status: string;
        attempts: number;
        lastError: string;
        steps: { done: boolean }[];
      };
    }>('getTenantDetail', {}),
  );

async function ready(slug: string, over: Record<string, unknown> = {}): Promise<string> {
  const tenant = await provision(request(slug, over));
  await service.provisioning.tick();
  expect((await detail(tenant.tenantId)).tenant.status).toBe('TENANT_STATUS_ACTIVE');
  return tenant.tenantId;
}

/** Event types a tenant has written, in order. */
async function events(tenantId: string): Promise<string[]> {
  await owner.query('BEGIN');
  await owner.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
  const rows = await owner.query<{ event_type: string }>(
    `SELECT envelope->>'eventType' AS event_type FROM outbox_events WHERE tenant_id = $1 ORDER BY created_at, event_id`,
    [tenantId],
  );
  await owner.query('COMMIT');
  return rows.rows.map((row) => row.event_type);
}

/** Skips the back-off wait. */
const dueNow = (tenantId: string) =>
  owner.query(`UPDATE provisioning_jobs SET next_attempt_at = now() WHERE tenant_id = $1`, [
    tenantId,
  ]);

function webhook(tenantId: string, invoice: Invoice, reference: string, amount?: string) {
  const at = Math.floor(now.getTime() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      type: 'checkout.session.completed',
      created: at,
      data: {
        object: {
          id: `cs_${reference}`,
          payment_status: 'paid',
          payment_intent: reference,
          amount_total: Number(amount ?? invoice.totalMinor),
          currency: 'inr',
          metadata: { bloomonn_tenant_id: tenantId, bloomonn_invoice_id: invoice.invoiceId },
        },
      },
    }),
  );
  const v1 = createHmac('sha256', WEBHOOK_SECRET)
    .update(`${at}.${payload.toString()}`)
    .digest('hex');
  return { provider: 'stripe', payload, signature: `t=${at},v1=${v1}` };
}

beforeAll(async () => {
  await new Migrator({
    connectionString: ownerUrl,
    directory: join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations'),
  }).up();
  await Promise.all([owner.connect(), app.connect()]);
  stripeApi = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      stripeCalls.push({ path: req.url ?? '', form: new URLSearchParams(body) });
      const id = `cs_${stripeCalls.length}`;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          id,
          url: `https://checkout.example/${id}`,
          expires_at: Math.floor(now.getTime() / 1000) + 86_400,
        }),
      );
    });
  });
  await new Promise<void>((resolve) => stripeApi.listen(0, '127.0.0.1', resolve));
  const stripePort = (stripeApi.address() as AddressInfo).port;

  const config = loadConfig(tenancyEnvSchema, {
    NODE_ENV: 'test',
    CELL_ID: CELL,
    DATABASE_URL: appUrl,
    GRPC_INSECURE_LOCAL: 'true',
    PLATFORM_BASE_DOMAIN: 'bloomonn.test',
    LOG_LEVEL: 'fatal',
    KAFKA_BROKERS: required('TEST_KAFKA_BROKERS'),
    KAFKA_REPLICATION_FACTOR: '1',
    IDENTITY_GRPC_ADDRESS: '127.0.0.1:1',
    EMAIL_TRANSPORT: 'smtp',
    EMAIL_FROM: 'Bloomonn <no-reply@bloomonn.test>',
    SMTP_HOST: '127.0.0.1',
    BILLING_ISSUER_NAME: 'Test Issuer',
    BILLING_ISSUER_ADDRESS: '1 Test Street',
    BILLING_INVOICE_PREFIX: 'TST',
  });
  const port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const free = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(free));
    });
  });
  service = await createTenancyService(config, createLogger({ service: 'test', level: 'fatal' }), {
    url: `127.0.0.1:${port}`,
    identity,
    email: mail,
    provider: new StripeProvider('unit-key', WEBHOOK_SECRET, `http://127.0.0.1:${stripePort}`),
    now: () => now,
    workers: false,
  });
  await service.start();
  const client = (proto: string, name: string) =>
    new GrpcUpstream(
      `@bloomonn/contracts/proto/platform/${proto}`,
      name,
      `127.0.0.1:${port}`,
      grpc.credentials.createInsecure(),
    );
  registry = client('tenancy/v1/tenancy.proto', 'platform.tenancy.v1.TenantRegistryService');
  billing = client('billing/v1/billing.proto', 'platform.billing.v1.BillingService');
  control = client(
    'controlplane/v1/controlplane.proto',
    'platform.controlplane.v1.ControlPlaneService',
  );

  for (const [planKey, amount, keys] of [
    [plans.starter, '10000', ['module.people']],
    [plans.growth, '20000', ['module.people', 'module.payroll']],
  ] as const) {
    await control.unary('savePlan', {
      operatorId: OPERATOR,
      plan: {
        planKey,
        name: planKey,
        description: '',
        status: 'active',
        minSeats: 1,
        prices: [
          { currency: 'INR', interval: 'BILLING_INTERVAL_MONTH', unitAmountMinor: amount },
          { currency: 'INR', interval: 'BILLING_INTERVAL_YEAR', unitAmountMinor: `${amount}0` },
        ],
        entitlementKeys: keys,
      },
    });
  }
}, 60_000);

afterAll(async () => {
  for (const client of [registry, billing, control]) client?.close();
  await service?.shutdown();
  await new Promise((resolve) => stripeApi.close(resolve));
  await Promise.all([owner.end(), app.end()]);
});

describe('provisioning', () => {
  it('reserves at once, then sets everything up and welcomes the owner', async () => {
    const tenant = await provision(request('alpha', { trialDays: 14 }));
    expect(tenant.status).toBe('TENANT_STATUS_PROVISIONING');
    await service.provisioning.tick();
    const view = await detail(tenant.tenantId);
    expect(view.tenant.status).toBe('TENANT_STATUS_ACTIVE');
    expect(view.provisioning.status).toBe('PROVISIONING_STATUS_SUCCEEDED');
    expect(view.provisioning.steps.every((step) => step.done)).toBe(true);
    const plan = await overview(tenant.tenantId);
    expect(plan.subscription.status).toBe('SUBSCRIPTION_STATUS_TRIALING');
    expect(plan.entitlementKeys).toEqual(['module.people']);
    expect(await invoices(tenant.tenantId)).toEqual([]);
    expect(identity.welcomed.at(-1)).toEqual({
      name: 'Org alpha',
      url: `https://alpha-${suffix}.bloomonn.test/`,
    });
    expect(await events(tenant.tenantId)).toEqual(
      expect.arrayContaining(['billing.subscription.created', 'tenancy.tenant.activated']),
    );
  });

  it('returns the same organisation for a repeated key and refuses the key for another', async () => {
    const body = request('repeat');
    const [first, second] = await Promise.all([provision(body), provision(body)]);
    expect(second.tenantId).toBe(first.tenantId);
    await expect(provision({ ...body, seats: 11 })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(provision(request('repeat'))).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });
    await service.provisioning.tick();
  });

  it('names every wrong field at once and reserves nothing', async () => {
    const error = await provision(
      request('bad', { slug: 'console', ownerEmail: 'nope', country: 'India', trialDays: 91 }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).fieldViolations.map((v) => v.field).sort()).toEqual([
      'country',
      'ownerEmail',
      'slug',
      'trialDays',
    ]);
    await expect(provision(request('bad', { planKey: 'no_such_plan' }))).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  it('retries an outage by itself and continues without repeating finished steps', async () => {
    identity.failures = [new AppError('UNAVAILABLE', 'identity is down')];
    const tenant = await provision(request('outage'));
    await service.provisioning.tick();
    let view = await detail(tenant.tenantId);
    expect(view.provisioning).toMatchObject({
      status: 'PROVISIONING_STATUS_RUNNING',
      attempts: 1,
    });
    // Waiting for the back-off, so nothing is due yet.
    expect(await service.provisioning.tick()).toBe(false);
    await dueNow(tenant.tenantId);
    await service.provisioning.tick();
    view = await detail(tenant.tenantId);
    expect(view.tenant.status).toBe('TENANT_STATUS_ACTIVE');
    expect(view.provisioning.lastError).toBe('');
  });

  it('stops after five failures, and a manual retry finishes the job', async () => {
    identity.failures = Array.from(
      { length: 5 },
      () => new AppError('UNAVAILABLE', 'identity is down'),
    );
    const tenant = await provision(request('failing'));
    for (let i = 0; i < 5; i += 1) {
      await dueNow(tenant.tenantId);
      await service.provisioning.tick();
    }
    expect((await detail(tenant.tenantId)).provisioning.status).toBe('PROVISIONING_STATUS_FAILED');
    await dueNow(tenant.tenantId);
    expect(await service.provisioning.tick()).toBe(false);
    await asOperator(tenant.tenantId, () => control.unary('retryProvisioning', {}));
    await service.provisioning.tick();
    expect((await detail(tenant.tenantId)).tenant.status).toBe('TENANT_STATUS_ACTIVE');
    expect(await events(tenant.tenantId)).toEqual(
      expect.arrayContaining([
        'tenancy.tenant.provisioning_failed',
        'tenancy.tenant.provisioning_retried',
      ]),
    );
    await expect(
      asOperator(tenant.tenantId, () => control.unary('retryProvisioning', {})),
    ).rejects.toMatchObject({ code: 'FAILED_PRECONDITION' });
  });

  it('fails at once on a permanent error, and lets two workers share the queue safely', async () => {
    identity.failures = [new AppError('INVALID_ARGUMENT', 'owner refused')];
    const bad = await provision(request('permanent'));
    await service.provisioning.tick();
    expect((await detail(bad.tenantId)).provisioning.status).toBe('PROVISIONING_STATUS_FAILED');

    const before = identity.provisioned;
    await provision(request('shared'));
    const ran = await Promise.all([service.provisioning.tick(), service.provisioning.tick()]);
    expect(ran.filter(Boolean)).toHaveLength(1);
    expect(identity.provisioned).toBe(before + 1);
  });
});

describe('suspension', () => {
  it('suspends with a reason, never bills the time away, and reactivates', async () => {
    const id = await ready('paused');
    await expect(
      asOperator(id, () => control.unary('suspendTenant', { reason: '' })),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await asOperator(id, () => control.unary('suspendTenant', { reason: 'Requested by owner' }));
    const found = await registry.unary<{ tenant: Tenant }>('resolveTenantByHost', {
      host: `paused-${suffix}.bloomonn.test`,
    });
    expect(found.tenant.status).toBe('TENANT_STATUS_SUSPENDED');
    await expect(
      asOperator(id, () => control.unary('suspendTenant', { reason: 'Again please' })),
    ).rejects.toMatchObject({ code: 'FAILED_PRECONDITION' });

    const start = now;
    now = tomorrow(75);
    await service.clock.tick();
    expect(await invoices(id)).toHaveLength(1);
    await asOperator(id, () => control.unary('reactivateTenant', { reason: 'All settled now' }));
    const { subscription } = await overview(id);
    expect(subscription.currentPeriodStart).toBe(now.toISOString());
    expect(await invoices(id)).toHaveLength(2);
    expect(await events(id)).toEqual(
      expect.arrayContaining(['tenancy.tenant.suspended', 'tenancy.tenant.reactivated']),
    );
    now = start;
  });

  it('refuses control-plane calls from a tenant user', async () => {
    const id = await ready('intruder');
    for (const [method, body] of [
      ['getTenantDetail', {}],
      ['suspendTenant', { reason: 'mischief' }],
      ['setTenantTax', { taxLabel: 'GST', taxRateBp: 0 }],
      ['setEntitlementOverride', { override: { entitlementKey: 'module.payroll', enabled: true } }],
    ] as const) {
      await expect(
        asOwner(id, () => control.unary(method, body)),
        method,
      ).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
    }
  });
});

describe('billing', () => {
  it('invoices a new period with tax, emails it once and retries a failed email', async () => {
    const id = await ready('invoiced', { trialDays: 14 });
    await asOperator(id, () => control.unary('setTenantTax', { taxLabel: 'GST', taxRateBp: 1800 }));
    now = tomorrow(14);
    mail.fail = true;
    await service.clock.tick();
    const [invoice] = await invoices(id);
    expect(invoice).toMatchObject({
      status: 'INVOICE_STATUS_OPEN',
      subtotalMinor: '100000',
      taxMinor: '18000',
      totalMinor: '118000',
    });
    mail.fail = false;
    const mine = () => mail.sent.filter((m) => m.subject.includes('Org invoiced'));
    await service.clock.tick();
    expect(mine()).toHaveLength(0);
    now = new Date(now.getTime() + 6 * 60_000);
    await service.clock.tick();
    await service.clock.tick();
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toMatchObject({ to: 'owner@invoiced.example' });
    expect(mine()[0]?.text).toContain(
      `https://invoiced-${suffix}.bloomonn.test/settings/billing/invoice?id=${invoice?.invoiceId}`,
    );
  });

  it('charges an increase for the days left now, and leaves a decrease for renewal', async () => {
    const id = await ready('changing');
    let { subscription } = await overview(id);
    const change = (body: object) =>
      asOwner(id, () =>
        billing.unary<{ effective: string; dueNowMinor: string; subscription: Subscription }>(
          'changeSubscription',
          { interval: 'BILLING_INTERVAL_MONTH', ...body },
        ),
      );
    const more = { planKey: plans.growth, seats: 10, version: subscription.version };
    const preview = await change({ ...more, preview: true });
    expect(preview).toMatchObject({ effective: 'now', dueNowMinor: '100000' });
    expect(await invoices(id)).toHaveLength(1);
    await change(more);
    expect(await invoices(id)).toHaveLength(2);
    expect((await overview(id)).entitlementKeys).toEqual(['module.payroll', 'module.people']);
    await expect(change(more)).rejects.toMatchObject({ code: 'CONFLICT' });

    ({ subscription } = await overview(id));
    const less = await change({ planKey: plans.growth, seats: 4, version: subscription.version });
    expect(less).toMatchObject({ effective: 'renewal', dueNowMinor: '0' });
    expect(less.subscription).toMatchObject({ seats: 10, pendingChange: { seats: 4 } });
    const start = now;
    now = new Date(subscription.currentPeriodEnd);
    await service.clock.tick();
    expect((await overview(id)).subscription.seats).toBe(4);
    now = start;
  });

  it('marks overdue, keeps modules on, and recovers when the transfer is recorded', async () => {
    const id = await ready('overdue');
    const start = now;
    now = tomorrow(15);
    await service.clock.tick();
    const late = await overview(id);
    expect(late.subscription.status).toBe('SUBSCRIPTION_STATUS_PAST_DUE');
    expect(late.entitlementKeys).toEqual(['module.people']);
    const [invoice] = await invoices(id);
    const pay = (over: object = {}) =>
      asOperator(id, () =>
        control.unary<{ invoice: Invoice }>('recordPayment', {
          invoiceId: invoice?.invoiceId,
          reference: `NEFT-${suffix}`,
          amountMinor: invoice?.totalMinor,
          receivedAt: now.toISOString(),
          ...over,
        }),
      );
    await expect(pay({ amountMinor: '1' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect((await pay()).invoice.status).toBe('INVOICE_STATUS_PAID');
    await expect(pay()).rejects.toMatchObject({ code: 'FAILED_PRECONDITION' });
    expect((await overview(id)).subscription.status).toBe('SUBSCRIPTION_STATUS_ACTIVE');
    now = start;
  });

  it('takes an online payment once, however often the webhook arrives', async () => {
    const id = await ready('online');
    const [invoice] = await invoices(id);
    if (!invoice) throw new Error('no invoice');
    const checkout = (returnUrl: string) =>
      asOwner(id, () =>
        billing.unary<{ url: string }>('createCheckout', {
          invoiceId: invoice.invoiceId,
          returnUrl,
        }),
      );
    await expect(checkout('https://evil.example/')).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
    const back = `https://online-${suffix}.bloomonn.test/settings/billing`;
    const [one, two] = await Promise.all([checkout(back), checkout(back)]);
    expect(two.url).toBe(one.url);
    expect(stripeCalls.at(-1)?.form.get('line_items[0][price_data][unit_amount]')).toBe('100000');

    const event = webhook(id, invoice, `pi_${suffix}`);
    await expect(
      billing.unary('handlePaymentWebhook', { ...event, signature: 't=1,v1=00' }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await billing.unary('handlePaymentWebhook', event);
    await billing.unary('handlePaymentWebhook', event);
    const view = await asOwner(id, () =>
      billing.unary<{ invoice: Invoice }>('getInvoice', { invoiceId: invoice.invoiceId }),
    );
    expect(view.invoice.status).toBe('INVOICE_STATUS_PAID');
    expect(view.invoice.payments).toHaveLength(1);

    // A second real payment is kept and flagged for refund, never lost.
    await billing.unary('handlePaymentWebhook', webhook(id, invoice, `pi_${suffix}_2`));
    const after = await asOwner(id, () =>
      billing.unary<{ invoice: Invoice }>('getInvoice', { invoiceId: invoice.invoiceId }),
    );
    expect(after.invoice.payments.map((p) => p.applied).sort()).toEqual([false, true]);
  });

  it('ends at the period end after cancellation and switches modules off', async () => {
    const id = await ready('leaving');
    const { subscription } = await overview(id);
    await asOwner(id, () =>
      billing.unary('setCancellation', {
        cancelAtPeriodEnd: true,
        version: subscription.version,
      }),
    );
    const start = now;
    now = new Date(subscription.currentPeriodEnd);
    await service.clock.tick();
    const ended = await overview(id);
    expect(ended.subscription.status).toBe('SUBSCRIPTION_STATUS_CANCELED');
    expect(ended.entitlementKeys).toEqual([]);
    now = start;
  });

  it('applies module exceptions until they expire', async () => {
    const id = await ready('exception');
    await asOperator(id, () =>
      control.unary('setEntitlementOverride', {
        override: {
          entitlementKey: 'module.payroll',
          enabled: true,
          reason: 'Pilot customer',
          expiresAt: tomorrow(5).toISOString(),
        },
      }),
    );
    expect((await overview(id)).entitlementKeys).toEqual(['module.payroll', 'module.people']);
    const start = now;
    now = tomorrow(6);
    expect((await overview(id)).entitlementKeys).toEqual(['module.people']);
    now = start;
    await asOperator(id, () =>
      control.unary('removeEntitlementOverride', { entitlementKey: 'module.payroll' }),
    );
    expect((await overview(id)).entitlementKeys).toEqual(['module.people']);
  });
});

describe('isolation and database rights', () => {
  it('never shows one organisation the invoices of another', async () => {
    const [a, b] = [await ready('iso-a'), await ready('iso-b')];
    const [theirs] = await invoices(b);
    await expect(
      asOwner(a, () => billing.unary('getInvoice', { invoiceId: theirs?.invoiceId })),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      asOperator(a, () =>
        control.unary('voidInvoice', { invoiceId: theirs?.invoiceId, reason: 'wrong tenant' }),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('pages and searches organisations newest first', async () => {
    const seen: string[] = [];
    let pageToken = '';
    do {
      const page = await control.unary<{ tenants: { tenant: Tenant }[]; nextPageToken: string }>(
        'listTenants',
        { pageSize: 4, pageToken, search: 'Org iso' },
      );
      seen.push(...page.tenants.map((t) => t.tenant.slug));
      pageToken = page.nextPageToken;
    } while (pageToken);
    const mine = seen.filter((slug) => slug.endsWith(suffix));
    expect(mine).toEqual([`iso-b-${suffix}`, `iso-a-${suffix}`]);
  });

  it('lets cross-tenant reads see only subscriptions and invoices, and never write', async () => {
    const count = async (table: string) =>
      (await app.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.n;
    expect(await count('invoices')).toBe(0);
    await app.query(`SELECT set_config('app.platform_read', 'on', false)`);
    expect(await count('invoices')).toBeGreaterThan(0);
    expect(await count('subscriptions')).toBeGreaterThan(0);
    for (const table of [
      'billing_accounts',
      'payments',
      'invoice_lines',
      'entitlement_overrides',
    ]) {
      expect(await count(table), table).toBe(0);
    }
    const written = await app.query(`UPDATE invoices SET status = 'void'`);
    expect(written.rowCount).toBe(0);
    await app.query(`SELECT set_config('app.platform_read', '', false)`);
  });

  it('keeps the runtime role away from history and addresses', async () => {
    for (const statement of [
      `DELETE FROM tenants`,
      `UPDATE tenants SET slug = 'stolen'`,
      `UPDATE tenants SET cell_id = 'elsewhere'`,
      `DELETE FROM invoices`,
      `UPDATE invoices SET total_minor = 0`,
      `UPDATE payments SET amount_minor = 0`,
      `DELETE FROM platform_audit_log`,
      `UPDATE platform_audit_log SET actor = 'x'`,
    ]) {
      await expect(app.query(statement), statement).rejects.toMatchObject({ code: '42501' });
    }
    expect(await findRowLevelSecurityViolations(ownerUrl)).toEqual([]);
  });
});
