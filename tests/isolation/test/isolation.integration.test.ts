/**
 * Exit gate of every phase: cross-tenant isolation, tested with two organisations against the real
 * tenancy, identity, audit and gateway services (PostgreSQL, Kafka, Valkey).
 *
 * Tenant A (Alice) and tenant B (Bob) each have an owner with a second factor, so every permission
 * check passes and only tenant boundaries stand between them. Each test tries to cross a boundary
 * and expects to be stopped:
 *
 *   - every public route in the OpenAPI contract, with a foreign session, a forged x-tenant-id and
 *     the platform host (a new route without a case here fails the suite);
 *   - every route of the operator console, from the customer side of the fence, and one
 *     organisation's invoice asked for through another;
 *   - session cookies, invitation tokens and audit page cursors carried to the other tenant;
 *   - per-tenant rate-limit counters in Valkey;
 *   - Kafka message keys and tenant headers from the outbox, and the audit trail built from them;
 *   - gRPC calls with missing, malformed or other-cell tenant context;
 *   - row-level security on every tenant table of every service database.
 *
 * Needs the same TEST_* variables as the service integration suites (see the CI workflow).
 */
import 'reflect-metadata';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { Redis } from 'iovalkey';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Database, findRowLevelSecurityViolations, Migrator, sql } from '@bloomonn/db';
import { contextToMetadata } from '@bloomonn/grpc';
import { createLogger } from '@bloomonn/observability';
import { loadConfig } from '@bloomonn/service-kit';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { gatewayEnvSchema } from '@bloomonn/api-gateway/src/config.js';
import { createGateway, type GatewayRuntime } from '@bloomonn/api-gateway/src/server.js';
import { auditEnvSchema } from '@bloomonn/audit/src/config.js';
import { createAuditService, type AuditRuntime } from '@bloomonn/audit/src/server.js';
import { bootstrapTenantAccess } from '@bloomonn/identity/src/bootstrap.js';
import { identityEnvSchema } from '@bloomonn/identity/src/config.js';
import type { EmailMessage, EmailSender } from '@bloomonn/email';
import { createIdentityService, type IdentityRuntime } from '@bloomonn/identity/src/server.js';
import { billing } from '@bloomonn/tenancy-billing/src/billing.repository.js';
import { tenancyEnvSchema } from '@bloomonn/tenancy-billing/src/config.js';
import { createTenancyService, type TenancyRuntime } from '@bloomonn/tenancy-billing/src/server.js';
import type { PaymentProvider } from '@bloomonn/tenancy-billing/src/stripe.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const suffix = randomBytes(4).toString('hex');
const BASE = 'bloomonn.test';
const CELL = `cell-iso-${suffix}`;
const slugs = { a: `iso-a-${suffix}`, b: `iso-b-${suffix}` };
const HOST_A = `${slugs.a}.${BASE}`;
const HOST_B = `${slugs.b}.${BASE}`;
const alice = `alice-${suffix}@example.test`;
const bob = `bob-${suffix}@example.test`;
const operator = `operator-${suffix}@example.test`;
const planKey = `iso_${suffix}`;
const HOST_CONSOLE = `console.${BASE}`;
const invitee = `invitee-${suffix}@example.test`;
const TENANT_LIMIT = 400;
const randomNet = () =>
  `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::${randomBytes(1).toString('hex')}`;
const CLIENT_IP = randomNet();
const logger = createLogger({
  service: 'test',
  level: process.env['TEST_LOG_LEVEL'] === 'debug' ? 'debug' : 'fatal',
});

class CapturingEmail implements EmailSender {
  readonly sent: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }
  lastTo(to: string): EmailMessage {
    const message = [...this.sent].reverse().find((m) => m.to === to);
    if (!message) throw new Error(`no email to ${to}`);
    return message;
  }
}
const email = new CapturingEmail();

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

function totp(base32Secret: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of base32Secret.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  }
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0xf;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

let gatewayPort = 0;

/** A payment page that is never opened: no test here talks to Stripe. */
const payments: PaymentProvider = {
  name: 'stripe',
  createCheckout: (input) =>
    Promise.resolve({
      sessionId: `cs_${input.invoiceId}`,
      url: `https://checkout.example.test/${input.invoiceId}`,
      expiresAt: new Date(Date.now() + 1_800_000),
    }),
  expireCheckout: () => Promise.resolve(true),
  parseWebhook: () => undefined,
};

/** Plain HTTP so the Host header can be set (fetch forbids it). */
function send(
  method: string,
  path: string,
  options: {
    host?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<Reply> {
  const host = options.host ?? HOST_A;
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers: Record<string, string> = {
    host,
    'x-forwarded-for': CLIENT_IP,
    ...(payload
      ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) }
      : {}),
    ...(method !== 'GET' ? { origin: `http://${host}` } : {}),
    ...(options.cookie ? { cookie: options.cookie } : {}),
    ...options.headers,
  };
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: gatewayPort, method, path, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: Record<string, unknown>;
          try {
            body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            body = { text };
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function setCookies(reply: Reply): string[] {
  const raw = reply.headers['set-cookie'];
  return Array.isArray(raw) ? raw : raw ? [raw] : [];
}

function sessionCookie(reply: Reply): string {
  const session = setCookies(reply).find((c) => c.startsWith('bloomonn.session_token='));
  if (!session) throw new Error(`no session cookie (status ${reply.status})`);
  return session.split(';')[0] ?? '';
}

let lastSignIn: Reply | undefined;
async function signIn(address: string, host: string): Promise<string> {
  const sent = await send('POST', '/v1/auth/email-otp/send-verification-otp', {
    host,
    body: { email: address, type: 'sign-in' },
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  const code = /(\d{6})/.exec(email.lastTo(address).subject)?.[1];
  if (!code) throw new Error('no code in email');
  lastSignIn = await send('POST', '/v1/auth/sign-in/email-otp', {
    host,
    body: { email: address, otp: code },
  });
  return sessionCookie(lastSignIn);
}

async function stepUp(cookie: string, host: string): Promise<string> {
  // Each person is on their own network, as the limit on second-factor calls is per address.
  const headers = { 'x-forwarded-for': randomNet() };
  const enabled = await send('POST', '/v1/auth/two-factor/enable', {
    host,
    cookie,
    headers,
    body: {},
  });
  expect(enabled.status).toBe(200);
  const secret = new URL(String(enabled.body['totpURI'])).searchParams.get('secret') ?? '';
  const verified = await send('POST', '/v1/auth/two-factor/verify-totp', {
    host,
    cookie,
    headers,
    body: { code: totp(secret) },
  });
  expect(verified.status).toBe(200);
  return sessionCookie(verified);
}

const tenancyOwner = new pg.Client({ connectionString: required('TEST_DB_OWNER_URL') });
const tenants = { a: '', b: '' };
let tenancy: TenancyRuntime;
let tenancyDb: Database;
let operatorCookie = '';
const invoices = { a: '', b: '' };
let identity: IdentityRuntime;
let audit: AuditRuntime;
let gateway: GatewayRuntime;
let identityDb: Database;
let auditClient: grpc.Client;
let aliceCookie = '';
let bobCookie = '';
let aliceUserId = '';

const SERVICE_DATABASES = [
  ['tenancy', 'TEST_DB_OWNER_URL', 'services/tenancy-billing/migrations'],
  ['identity', 'TEST_IDENTITY_DB_OWNER_URL', 'services/identity/migrations'],
  ['documents', 'TEST_DOCUMENTS_DB_OWNER_URL', 'services/documents/migrations'],
  ['audit', 'TEST_AUDIT_DB_OWNER_URL', 'services/audit/migrations'],
] as const;

beforeAll(async () => {
  for (const [, variable, directory] of SERVICE_DATABASES) {
    await new Migrator({
      connectionString: required(variable),
      directory: join(root, directory),
    }).up();
  }

  await tenancyOwner.connect();
  const insert = async (slug: string) => {
    const result = await tenancyOwner.query<{ tenant_id: string }>(
      `INSERT INTO tenants (slug, display_name, status, cell_id, default_data_region)
       VALUES ($1, $2, 'active', $3, 'ap-south-1') RETURNING tenant_id`,
      [slug, `Org ${slug}`, CELL],
    );
    return result.rows[0]?.tenant_id ?? '';
  };
  tenants.a = await insert(slugs.a);
  tenants.b = await insert(slugs.b);

  const kafka = required('TEST_KAFKA_BROKERS');
  const [tenancyPort, identityGrpc, identityHttp, auditPort] = await Promise.all([
    freePort(),
    freePort(),
    freePort(),
    freePort(),
  ]);
  gatewayPort = await freePort();

  tenancy = await createTenancyService(
    loadConfig(tenancyEnvSchema, {
      NODE_ENV: 'test',
      CELL_ID: CELL,
      DATABASE_URL: required('TEST_DB_APP_URL'),
      GRPC_INSECURE_LOCAL: 'true',
      PLATFORM_BASE_DOMAIN: BASE,
      PUBLIC_SCHEME: 'http',
      KAFKA_BROKERS: kafka,
      IDENTITY_GRPC_ADDRESS: `127.0.0.1:${identityGrpc}`,
      EMAIL_FROM: 'Bloomonn <no-reply@example.test>',
      BILLING_ISSUER_NAME: 'Test Issuer',
      BILLING_ISSUER_ADDRESS: '1 Test Street',
    }),
    logger,
    { url: `127.0.0.1:${tenancyPort}`, email, provider: payments },
  );
  await tenancy.start();

  identity = await createIdentityService(
    loadConfig(identityEnvSchema, {
      NODE_ENV: 'test',
      CELL_ID: CELL,
      DATABASE_URL: required('TEST_IDENTITY_DB_APP_URL'),
      GRPC_INSECURE_LOCAL: 'true',
      KAFKA_BROKERS: kafka,
      PLATFORM_BASE_DOMAIN: BASE,
      AUTH_SECRET: randomBytes(32).toString('hex'),
      EMAIL_FROM: 'Bloomonn <no-reply@example.test>',
    }),
    logger,
    { grpcUrl: `127.0.0.1:${identityGrpc}`, httpAddress: `127.0.0.1:${identityHttp}`, email },
  );
  await identity.start();

  audit = await createAuditService(
    loadConfig(auditEnvSchema, {
      NODE_ENV: 'test',
      CELL_ID: CELL,
      DATABASE_URL: required('TEST_AUDIT_DB_APP_URL'),
      GRPC_INSECURE_LOCAL: 'true',
      KAFKA_BROKERS: kafka,
      AUDIT_CONSUMER_GROUP: 'audit-isolation-it',
      PAGE_CURSOR_SECRET: randomBytes(32).toString('base64'),
    }),
    logger,
    { grpcUrl: `127.0.0.1:${auditPort}` },
  );
  await audit.start();

  gateway = await createGateway(
    loadConfig(gatewayEnvSchema, {
      NODE_ENV: 'test',
      CELL_ID: CELL,
      GRPC_INSECURE_LOCAL: 'true',
      PLATFORM_BASE_DOMAIN: BASE,
      PUBLIC_SCHEME: 'http',
      TENANCY_GRPC_ADDRESS: `127.0.0.1:${tenancyPort}`,
      IDENTITY_GRPC_ADDRESS: `127.0.0.1:${identityGrpc}`,
      IDENTITY_AUTH_HTTP_URL: `http://127.0.0.1:${identityHttp}`,
      AUDIT_GRPC_ADDRESS: `127.0.0.1:${auditPort}`,
      VALKEY_URL: required('TEST_VALKEY_URL'),
      RATE_LIMIT_IP_PER_MINUTE: '5000',
      RATE_LIMIT_AUTH_PER_MINUTE: '500',
      RATE_LIMIT_TENANT_PER_MINUTE: String(TENANT_LIMIT),
    }),
    logger,
    { httpAddress: `127.0.0.1:${gatewayPort}` },
  );
  await gateway.start();

  identityDb = new Database({
    connectionString: required('TEST_IDENTITY_DB_APP_URL'),
    cellId: CELL,
    applicationName: 'isolation-test',
  });
  const inTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
    runWithTenantContext(
      {
        tenantId,
        cellId: CELL,
        actor: { type: 'system', id: 'test' },
        correlationId: `iso-${suffix}`,
      },
      fn,
    );
  aliceUserId = (await inTenant(tenants.a, () => bootstrapTenantAccess(identityDb, alice, 'Alice')))
    .userId;
  await inTenant(tenants.b, () => bootstrapTenantAccess(identityDb, bob, 'Bob'));

  // Both organisations pay for the same plan, so each has an invoice of its own.
  tenancyDb = new Database({
    connectionString: required('TEST_DB_APP_URL'),
    cellId: CELL,
    applicationName: 'isolation-test',
  });
  await tenancyDb.withPlatformTransaction((tx) =>
    billing.savePlan(tx, {
      plan_key: planKey,
      name: 'Isolation plan',
      description: '',
      status: 'active',
      min_seats: 1,
      prices: [{ currency: 'INR', interval: 'month', unit_amount_minor: 10_000n }],
      entitlement_keys: ['module.people'],
    }),
  );
  for (const key of ['a', 'b'] as const) {
    await inTenant(tenants[key], async () => {
      await tenancyDb.withTenantTransaction(async (tx) => {
        await billing.createAccount(tx, {
          legalName: `Org ${key}`,
          email: key === 'a' ? alice : bob,
          country: 'IN',
        });
        await tenancy.billing.createSubscription(tx, {
          planKey,
          currency: 'INR',
          interval: 'month',
          seats: 10,
          unitAmount: 10_000n,
          trialDays: 0,
        });
      });
      const [invoice] = await tenancy.billing.listInvoices(1, undefined);
      invoices[key] = invoice?.invoice_id ?? '';
    });
  }

  aliceCookie = await stepUp(await signIn(alice, HOST_A), HOST_A);
  bobCookie = await stepUp(await signIn(bob, HOST_B), HOST_B);

  const identityOwner = new pg.Client({ connectionString: required('TEST_IDENTITY_DB_OWNER_URL') });
  await identityOwner.connect();
  await identityOwner.query(
    `WITH person AS (
       INSERT INTO auth_user ("name", "email", "emailVerified") VALUES ('Operator', $1, false) RETURNING "id")
     INSERT INTO platform_operators (user_id, role, changed_by) SELECT "id", 'admin', 'test' FROM person`,
    [operator],
  );
  await identityOwner.end();
  operatorCookie = await stepUp(await signIn(operator, HOST_CONSOLE), HOST_CONSOLE);

  const proto = fileURLToPath(
    import.meta.resolve('@bloomonn/contracts/proto/platform/audit/v1/audit.proto'),
  );
  const loaded = grpc.loadPackageDefinition(
    protoLoader.loadSync(proto, { longs: String, enums: String, defaults: true }),
  ) as unknown as { platform: { audit: { v1: { AuditService: grpc.ServiceClientConstructor } } } };
  auditClient = new loaded.platform.audit.v1.AuditService(
    `127.0.0.1:${auditPort}`,
    grpc.credentials.createInsecure(),
  );
}, 120_000);

afterAll(async () => {
  auditClient?.close();
  await gateway?.stop();
  await audit?.stop();
  await identity?.stop();
  await tenancy?.shutdown();
  await identityDb?.close();
  await tenancyDb?.close();
  const owner = new Database({
    connectionString: required('TEST_IDENTITY_DB_OWNER_URL'),
    cellId: CELL,
    applicationName: 'cleanup',
  });
  await owner.withPlatformTransaction((tx) =>
    tx.execute(sql`DELETE FROM auth_user WHERE "email" LIKE ${`%-${suffix}@example.test`}`),
  );
  await owner.close();
  // The two organisations stay: invoices can't be deleted. Names and the cell are unique per run.
  await tenancyOwner.end();
});

async function subscriptionVersion(): Promise<number> {
  const reply = await send('GET', '/v1/billing', { cookie: aliceCookie });
  return (reply.body['subscription'] as { version: number }).version;
}
const subscriptionChange = async (seats: number) => ({
  planKey,
  interval: 'month',
  seats,
  version: await subscriptionVersion(),
});

/**
 * One entry per operation in the OpenAPI contract. `tenant` routes act on one organisation's data
 * and get the full cross-tenant matrix; the others say why they are different and have their own
 * tests below.
 */
type RouteCase =
  | { kind: 'tenant'; body?: () => unknown }
  | { kind: 'console' }
  | { kind: 'user'; reason: string }
  | { kind: 'platform'; reason: string };

const ROUTES: Record<string, RouteCase> = {
  'GET /v1/me': { kind: 'tenant' },
  'POST /v1/invitations': {
    kind: 'tenant',
    body: () => ({ email: `probe-${suffix}@example.test`, roleKeys: ['employee'] }),
  },
  'GET /v1/audit-events': { kind: 'tenant' },
  'GET /v1/audit-events/verification': { kind: 'tenant' },
  'GET /v1/billing': { kind: 'tenant' },
  'PUT /v1/billing/account': {
    kind: 'tenant',
    body: () => ({
      legalName: 'Org a',
      billingEmail: alice,
      addressLine1: '1 Test Street',
      city: 'Pune',
      country: 'IN',
    }),
  },
  'POST /v1/billing/subscription/preview': { kind: 'tenant', body: () => subscriptionChange(11) },
  'PUT /v1/billing/subscription': { kind: 'tenant', body: () => subscriptionChange(12) },
  'PUT /v1/billing/subscription/cancellation': {
    kind: 'tenant',
    body: async () => ({ cancelAtPeriodEnd: false, version: await subscriptionVersion() }),
  },
  'GET /v1/billing/invoices': { kind: 'tenant' },
  'GET /v1/billing/invoices/{invoiceId}': { kind: 'tenant' },
  'POST /v1/billing/invoices/{invoiceId}/checkout': { kind: 'tenant', body: () => ({}) },
  'POST /v1/webhooks/stripe': {
    kind: 'platform',
    reason: "authenticated by Stripe's signature; tested in the tenancy and gateway suites",
  },
  'GET /v1/platform/me': { kind: 'console' },
  'GET /v1/platform/tenants': { kind: 'console' },
  'POST /v1/platform/tenants': { kind: 'console' },
  'GET /v1/platform/tenants/{tenantId}': { kind: 'console' },
  'POST /v1/platform/tenants/{tenantId}/provisioning/retry': { kind: 'console' },
  'POST /v1/platform/tenants/{tenantId}/owner-welcome': { kind: 'console' },
  'POST /v1/platform/tenants/{tenantId}/suspension': { kind: 'console' },
  'POST /v1/platform/tenants/{tenantId}/reactivation': { kind: 'console' },
  'PUT /v1/platform/tenants/{tenantId}/entitlement-overrides/{key}': { kind: 'console' },
  'DELETE /v1/platform/tenants/{tenantId}/entitlement-overrides/{key}': { kind: 'console' },
  'GET /v1/platform/tenants/{tenantId}/billing': { kind: 'console' },
  'PUT /v1/platform/tenants/{tenantId}/billing/tax': { kind: 'console' },
  'POST /v1/platform/tenants/{tenantId}/billing/subscription/preview': { kind: 'console' },
  'PUT /v1/platform/tenants/{tenantId}/billing/subscription': { kind: 'console' },
  'PUT /v1/platform/tenants/{tenantId}/billing/subscription/cancellation': { kind: 'console' },
  'GET /v1/platform/tenants/{tenantId}/billing/invoices': { kind: 'console' },
  'GET /v1/platform/tenants/{tenantId}/billing/invoices/{invoiceId}': { kind: 'console' },
  'POST /v1/platform/tenants/{tenantId}/billing/invoices/{invoiceId}/payments': {
    kind: 'console',
  },
  'POST /v1/platform/tenants/{tenantId}/billing/invoices/{invoiceId}/void': { kind: 'console' },
  'GET /v1/platform/plans': { kind: 'console' },
  'PUT /v1/platform/plans/{planKey}': { kind: 'console' },
  'POST /v1/invitations/accept': {
    kind: 'user',
    reason: 'the token names the organisation; tested with tokens carried across tenants',
  },
  'GET /v1/me/tenants': {
    kind: 'user',
    reason: "lists the caller's own memberships on any host; tested for leaks",
  },
  'POST /v1/auth/{path}': { kind: 'user', reason: 'session endpoints; cookies are host-only' },
  'GET /healthz': { kind: 'platform', reason: 'no tenant data' },
  'GET /readyz': { kind: 'platform', reason: 'no tenant data' },
};

const tenantRoutes = Object.entries(ROUTES).flatMap(([key, value]) => {
  if (value.kind !== 'tenant') return [];
  const [method = 'GET', path = '/'] = key.split(' ');
  return [{ key, method, path, body: value.body }];
});

const consoleRoutes = Object.entries(ROUTES).flatMap(([key, value]) => {
  if (value.kind !== 'console') return [];
  const [method = 'GET', path = '/'] = key.split(' ');
  return [{ key, method, path }];
});

/** Fills in organisation A's own ids. Runs inside a test, once they exist. */
const fill = (path: string) =>
  path
    .replace('{tenantId}', tenants.a)
    .replace('{invoiceId}', invoices.a)
    .replace('{planKey}', planKey)
    .replace('{key}', 'module.leave');

describe('the isolation matrix covers the whole public API', () => {
  it('has a case for every operation in the OpenAPI contract', () => {
    const contract = JSON.parse(
      readFileSync(join(root, 'packages/contracts/openapi/gateway.v1.json'), 'utf8'),
    ) as { paths: Record<string, Record<string, unknown>> };
    const operations = Object.entries(contract.paths).flatMap(([path, item]) =>
      Object.keys(item)
        .filter((method) => ['get', 'post', 'put', 'patch', 'delete'].includes(method))
        .map((method) => `${method.toUpperCase()} ${path}`),
    );
    expect(operations.sort()).toEqual(Object.keys(ROUTES).sort());
  });
});

describe.each(tenantRoutes)('$key', ({ method, path: template, body }) => {
  let path = '';
  let payload: unknown;
  beforeAll(async () => {
    path = fill(template);
    payload = await body?.();
  });
  const options = (extra: {
    host?: string;
    cookie?: string;
    headers?: Record<string, string>;
  }) => ({ ...extra, ...(payload === undefined ? {} : { body: payload }) });

  it("works for the organisation's own owner (the control case)", async () => {
    const own = await send(method, path, options({ cookie: aliceCookie }));
    expect(own.status, JSON.stringify(own.body)).toBeLessThan(300);
  });

  it("refuses a session from another organisation on this organisation's address", async () => {
    const reply = await send(method, path, options({ host: HOST_A, cookie: bobCookie }));
    expect(reply.status).toBe(403);
  });

  it("refuses an x-tenant-id that does not match the organisation's address", async () => {
    const reply = await send(
      method,
      path,
      options({ host: HOST_A, cookie: aliceCookie, headers: { 'x-tenant-id': tenants.b } }),
    );
    expect(reply.status).toBe(400);
  });

  it('refuses another organisation chosen with x-tenant-id on the platform host', async () => {
    const reply = await send(
      method,
      path,
      options({ host: BASE, cookie: aliceCookie, headers: { 'x-tenant-id': tenants.b } }),
    );
    expect(reply.status).toBe(403);
  });

  it('refuses a repeated or malformed x-tenant-id', async () => {
    for (const value of [`${tenants.a}, ${tenants.b}`, "' OR 1=1 --", '../b']) {
      const reply = await send(
        method,
        path,
        options({ host: BASE, cookie: aliceCookie, headers: { 'x-tenant-id': value } }),
      );
      expect(reply.status, value).toBe(400);
    }
  });
});

describe('billing records', () => {
  it("does not find another organisation's invoice from a signed-in owner's own address", async () => {
    const asBob = { host: HOST_B, cookie: bobCookie };
    expect((await send('GET', `/v1/billing/invoices/${invoices.b}`, asBob)).status).toBe(200);
    expect((await send('GET', `/v1/billing/invoices/${invoices.a}`, asBob)).status).toBe(404);
    const pay = await send('POST', `/v1/billing/invoices/${invoices.a}/checkout`, {
      ...asBob,
      body: {},
    });
    expect(pay.status).toBe(404);
    const list = await send('GET', '/v1/billing/invoices', asBob);
    expect((list.body['invoices'] as { invoiceId: string }[]).map((i) => i.invoiceId)).toEqual([
      invoices.b,
    ]);
  });
});

describe.each(consoleRoutes)('console only: $key', ({ method, path }) => {
  const body = method === 'GET' || method === 'DELETE' ? {} : { body: {} };

  it('does not exist on an organisation address or the platform address', async () => {
    for (const host of [HOST_A, BASE]) {
      for (const cookie of [aliceCookie, operatorCookie]) {
        const reply = await send(method, fill(path), { host, cookie, ...body });
        expect(reply.status, host).toBe(404);
      }
    }
  });

  it('refuses an owner who is not an operator, and anyone signed out', async () => {
    const asOwner = { host: HOST_CONSOLE, cookie: aliceCookie, ...body };
    expect((await send(method, fill(path), asOwner)).status).toBe(403);
    expect((await send(method, fill(path), { host: HOST_CONSOLE, ...body })).status).toBe(401);
  });
});

describe('operators', () => {
  const asOperator = () => ({ host: HOST_CONSOLE, cookie: operatorCookie });

  it('reach an organisation (the control case) without mixing it with another', async () => {
    const own = `/v1/platform/tenants/${tenants.a}/billing/invoices/${invoices.a}`;
    expect((await send('GET', own, asOperator())).status).toBe(200);
    const crossed = `/v1/platform/tenants/${tenants.b}/billing/invoices/${invoices.a}`;
    expect((await send('GET', crossed, asOperator())).status).toBe(404);
    const paid = await send('POST', `${crossed}/payments`, {
      ...asOperator(),
      body: { reference: 'UTR-1', amountMinor: '100000', receivedAt: '2027-01-01T00:00:00Z' },
    });
    expect(paid.status).toBe(404);
  });

  it("get no access to an organisation's own workspace", async () => {
    const reply = await send('GET', '/v1/me', { host: HOST_A, cookie: operatorCookie });
    expect(reply.status).toBe(403);
  });
});

describe('sessions and tokens carried across organisations', () => {
  it('issues host-only session cookies, so browsers never send them to another address', () => {
    const cookies = setCookies(lastSignIn as Reply).filter((c) => c.startsWith('bloomonn.'));
    expect(cookies.length).toBeGreaterThan(0);
    for (const cookie of cookies) {
      expect(cookie.toLowerCase()).not.toContain('domain=');
      expect(cookie.toLowerCase()).toContain('httponly');
    }
  });

  it("lists only the caller's organisations in the switcher", async () => {
    const reply = await send('GET', '/v1/me/tenants', { host: BASE, cookie: bobCookie });
    expect(reply.status).toBe(200);
    const ids = (reply.body['tenants'] as { tenantId: string }[]).map((t) => t.tenantId);
    expect(ids).toEqual([tenants.b]);
  });

  it('will not let an invitation from one organisation be used in another', async () => {
    const created = await send('POST', '/v1/invitations', {
      cookie: aliceCookie,
      body: { email: invitee, roleKeys: ['employee'] },
    });
    expect(created.status).toBe(201);
    const token = /token=([A-Za-z0-9_-]+)/.exec(email.lastTo(invitee).text)?.[1] ?? '';
    expect(token).not.toBe('');

    // The invitee, signed in on B's address, tries A's token there.
    const inviteeOnB = await signIn(invitee, HOST_B);
    const onB = await send('POST', '/v1/invitations/accept', {
      host: HOST_B,
      cookie: inviteeOnB,
      body: { token },
    });
    expect(onB.status).toBeGreaterThanOrEqual(400);
    expect((await send('GET', '/v1/me', { host: HOST_B, cookie: inviteeOnB })).status).toBe(403);

    // Bob, a stranger to A, cannot take the invitee's place even on A's address.
    const bobOnA = await signIn(bob, HOST_A);
    const stolen = await send('POST', '/v1/invitations/accept', {
      host: HOST_A,
      cookie: bobOnA,
      body: { token },
    });
    expect([403, 404]).toContain(stolen.status);
    expect((await send('GET', '/v1/me', { host: HOST_A, cookie: bobOnA })).status).toBe(403);
  });
});

describe('events', () => {
  it('keys every outbox message by its tenant, whose envelope names the same tenant', async () => {
    // FORCE RLS applies to the owner role too, so read each tenant's rows in its own context.
    const owner = new pg.Client({ connectionString: required('TEST_IDENTITY_DB_OWNER_URL') });
    await owner.connect();
    try {
      for (const tenantId of [tenants.a, tenants.b]) {
        await owner.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
        const { rows } = await owner.query<{
          tenant_id: string;
          message_key: string;
          envelope_tenant: string;
        }>(
          `SELECT tenant_id::text, message_key, envelope->>'tenantId' AS envelope_tenant
             FROM outbox_events`,
        );
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) {
          expect(row.tenant_id).toBe(tenantId);
          expect(row.message_key).toBe(tenantId);
          expect(row.envelope_tenant).toBe(tenantId);
        }
      }
    } finally {
      await owner.end();
    }
  });

  it("records each organisation's events only in its own audit trail", async () => {
    // Wait until A's invitation (created above) has been relayed through Kafka into A's trail.
    const deadline = Date.now() + 45_000;
    let aTypes: string[] = [];
    while (Date.now() < deadline) {
      const reply = await send('GET', '/v1/audit-events?pageSize=100', { cookie: aliceCookie });
      aTypes = (reply.body['events'] as { eventType: string }[]).map((e) => e.eventType);
      if (aTypes.includes('identity.invitation.created')) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(aTypes).toContain('identity.invitation.created');

    const b = await send('GET', '/v1/audit-events?pageSize=100', {
      host: HOST_B,
      cookie: bobCookie,
    });
    const bEvents = b.body['events'] as { eventType: string; actorId: string }[];
    expect(bEvents.map((e) => e.eventType)).not.toContain('identity.invitation.created');
    expect(bEvents.map((e) => e.actorId)).not.toContain(aliceUserId);
  }, 60_000);

  it('refuses an audit page cursor from another organisation', async () => {
    const first = await send('GET', '/v1/audit-events?pageSize=1', { cookie: aliceCookie });
    expect(first.status).toBe(200);
    const token = String(first.body['nextPageToken'] ?? '');
    // Alice's organisation has several events by now (bootstrap, sign-in factors, invitation).
    expect(token).not.toBe('');
    const replayed = await send(
      'GET',
      `/v1/audit-events?pageSize=1&pageToken=${encodeURIComponent(token)}`,
      {
        host: HOST_B,
        cookie: bobCookie,
      },
    );
    expect(replayed.status).toBe(400);
  });
});

describe('gRPC tenant context', () => {
  const list = (metadata: grpc.Metadata) =>
    new Promise<grpc.ServiceError | null>((resolve) => {
      const fn = (auditClient as unknown as Record<string, (...args: unknown[]) => void>)[
        'listAuditEvents'
      ];
      fn?.call(auditClient, { pageSize: 1 }, metadata, (error: grpc.ServiceError | null) =>
        resolve(error),
      );
    });
  const contextFor = (tenantId: string, cellId: string) =>
    runWithTenantContext(
      {
        tenantId,
        cellId,
        actor: { type: 'service', id: 'isolation-test' },
        correlationId: `iso-${suffix}`,
      },
      () => contextToMetadata(),
    );

  it('accepts a well-formed context (the control case)', async () => {
    expect(await list(contextFor(tenants.a, CELL))).toBeNull();
  });

  it('refuses calls with no tenant context', async () => {
    const error = await list(new grpc.Metadata());
    expect(error?.code).toBe(grpc.status.UNAUTHENTICATED);
  });

  it('refuses a duplicated tenant id', async () => {
    const metadata = contextFor(tenants.a, CELL);
    metadata.add('x-tenant-id', tenants.b);
    const error = await list(metadata);
    expect(error?.code).toBe(grpc.status.UNAUTHENTICATED);
  });

  it('refuses a context for another cell', async () => {
    const error = await list(contextFor(tenants.a, 'cell-elsewhere'));
    expect(error).not.toBeNull();
  });
});

describe('row-level security', () => {
  it.each(SERVICE_DATABASES)(
    'has no tenant table without forced RLS in the %s database',
    async (_, variable) => {
      expect(await findRowLevelSecurityViolations(required(variable))).toEqual([]);
    },
  );
});

describe('rate limits', () => {
  it('counts each organisation separately in Valkey', async () => {
    const valkey = new Redis(required('TEST_VALKEY_URL'));
    try {
      const keys = await valkey.keys(`rl:${CELL}:tenant:*`);
      expect(keys.some((key) => key.includes(tenants.a))).toBe(true);
      expect(keys.some((key) => key.includes(tenants.b))).toBe(true);
      expect(keys.some((key) => key.includes(tenants.a) && key.includes(tenants.b))).toBe(false);
    } finally {
      valkey.disconnect();
    }
  });

  it("does not let one organisation's traffic exhaust another's limit", async () => {
    let limited = false;
    for (let i = 0; i < TENANT_LIMIT + 5 && !limited; i++) {
      limited = (await send('GET', '/v1/me', { host: HOST_A })).status === 429;
    }
    expect(limited).toBe(true);
    const other = await send('GET', '/v1/me', { host: HOST_B, cookie: bobCookie });
    expect(other.status).toBe(200);
  }, 60_000);
});
