/**
 * Runs the gateway in front of the real tenancy, identity and audit services (PostgreSQL, Kafka,
 * Valkey), with tenants on their own hosts, and drives everything over HTTP the way a browser or
 * API client would: sign-in through the auth pass-through, step-up, tenant resolution, CSRF,
 * permissions, invitations, the audit trail and rate limits.
 *
 * Needs the local stack and:
 *   TEST_DB_OWNER_URL / TEST_DB_APP_URL                      tenancy database
 *   TEST_IDENTITY_DB_OWNER_URL / TEST_IDENTITY_DB_APP_URL    identity database
 *   TEST_AUDIT_DB_OWNER_URL / TEST_AUDIT_DB_APP_URL          audit database
 *   TEST_KAFKA_BROKERS, TEST_VALKEY_URL
 */
import 'reflect-metadata';
import { createHmac, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Database, Migrator, sql } from '@bloomonn/db';
import { createLogger } from '@bloomonn/observability';
import { loadConfig, type GrpcService } from '@bloomonn/service-kit';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { auditEnvSchema } from '@bloomonn/audit/src/config.js';
import { createAuditService, type AuditRuntime } from '@bloomonn/audit/src/server.js';
import { bootstrapTenantAccess } from '@bloomonn/identity/src/bootstrap.js';
import { identityEnvSchema } from '@bloomonn/identity/src/config.js';
import type { EmailMessage, EmailSender } from '@bloomonn/email';
import { createIdentityService, type IdentityRuntime } from '@bloomonn/identity/src/server.js';
import { tenancyEnvSchema } from '@bloomonn/tenancy-billing/src/config.js';
import { createTenancyService } from '@bloomonn/tenancy-billing/src/server.js';
import { gatewayEnvSchema } from '../src/config.js';
import { createGateway, type GatewayRuntime } from '../src/server.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const here = dirname(fileURLToPath(import.meta.url));
const services = join(here, '..', '..', '..', 'services');
const suffix = randomBytes(4).toString('hex');
const BASE = 'bloomonn.test';
// Its own cell, so no other test's provisioning worker picks up this run's work.
const CELL = `cell-gw-${suffix}`;
const slugs = {
  a: `gw-a-${suffix}`,
  b: `gw-b-${suffix}`,
  off: `gw-off-${suffix}`,
  far: `gw-far-${suffix}`,
};
const HOST_A = `${slugs.a}.${BASE}`;
const HOST_B = `${slugs.b}.${BASE}`;
const alice = `alice-${suffix}@example.test`;
const bob = `bob-${suffix}@example.test`;
const carol = `carol-${suffix}@example.test`;
const CONSOLE = `console.${BASE}`;
const STRIPE_SECRET = `unit-${suffix}`;
const randomNet = () =>
  `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::${randomBytes(1).toString('hex')}`;
// A fresh client network per run, so earlier runs' rate-limit counters do not apply.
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

interface Response {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

let gatewayPort = 0;

/** Plain HTTP so the Host header can be set (fetch forbids it). */
function send(
  method: string,
  path: string,
  options: {
    host?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
    ip?: string;
  } = {},
): Promise<Response> {
  const host = options.host ?? HOST_A;
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers: Record<string, string> = {
    host,
    'x-forwarded-for': options.ip ?? CLIENT_IP,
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

function sessionCookie(response: Response): string {
  const raw = response.headers['set-cookie'];
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const session = cookies.find((c) => c.startsWith('bloomonn.session_token='));
  if (!session) throw new Error(`no session cookie (status ${response.status})`);
  return session.split(';')[0] ?? '';
}

const email = new CapturingEmail();

async function signIn(address: string, host = HOST_A, ip = CLIENT_IP): Promise<string> {
  const sent = await send('POST', '/v1/auth/email-otp/send-verification-otp', {
    host,
    ip,
    body: { email: address, type: 'sign-in' },
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  const code = /(\d{6})/.exec(email.lastTo(address).subject)?.[1];
  if (!code) throw new Error('no code in email');
  return sessionCookie(
    await send('POST', '/v1/auth/sign-in/email-otp', {
      host,
      ip,
      body: { email: address, otp: code },
    }),
  );
}

async function stepUp(cookie: string, host = HOST_A, ip = CLIENT_IP): Promise<string> {
  const enabled = await send('POST', '/v1/auth/two-factor/enable', { host, ip, cookie, body: {} });
  expect(enabled.status).toBe(200);
  const secret = new URL(String(enabled.body['totpURI'])).searchParams.get('secret') ?? '';
  const verified = await send('POST', '/v1/auth/two-factor/verify-totp', {
    host,
    ip,
    cookie,
    body: { code: totp(secret) },
  });
  expect(verified.status).toBe(200);
  return sessionCookie(verified);
}

const tenancyOwner = new pg.Client({ connectionString: required('TEST_DB_OWNER_URL') });
const tenants = { a: '', b: '', off: '', far: '' };
let tenancy: GrpcService;
let identity: IdentityRuntime;
let audit: AuditRuntime;
let gateway: GatewayRuntime;
let identityDb: Database;

beforeAll(async () => {
  await new Migrator({
    connectionString: required('TEST_DB_OWNER_URL'),
    directory: join(services, 'tenancy-billing', 'migrations'),
  }).up();
  await new Migrator({
    connectionString: required('TEST_IDENTITY_DB_OWNER_URL'),
    directory: join(services, 'identity', 'migrations'),
  }).up();
  await new Migrator({
    connectionString: required('TEST_AUDIT_DB_OWNER_URL'),
    directory: join(services, 'audit', 'migrations'),
  }).up();

  await tenancyOwner.connect();
  const insert = async (slug: string, status: string, cell = CELL) => {
    const result = await tenancyOwner.query<{ tenant_id: string }>(
      `INSERT INTO tenants (slug, display_name, status, cell_id, default_data_region)
       VALUES ($1, $2, $3, $4, 'ap-south-1') RETURNING tenant_id`,
      [slug, `Org ${slug}`, status, cell],
    );
    return result.rows[0]?.tenant_id ?? '';
  };
  tenants.a = await insert(slugs.a, 'active');
  tenants.b = await insert(slugs.b, 'active');
  tenants.off = await insert(slugs.off, 'suspended');
  tenants.far = await insert(slugs.far, 'active', 'cell-elsewhere');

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
      STRIPE_SECRET_KEY: 'unit-key',
      STRIPE_WEBHOOK_SECRET: STRIPE_SECRET,
    }),
    logger,
    { url: `127.0.0.1:${tenancyPort}`, email },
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
      AUDIT_CONSUMER_GROUP: 'audit-gw-it',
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
      RATE_LIMIT_IP_PER_MINUTE: '200',
    }),
    logger,
    { httpAddress: `127.0.0.1:${gatewayPort}` },
  );
  await gateway.start();

  identityDb = new Database({
    connectionString: required('TEST_IDENTITY_DB_APP_URL'),
    cellId: CELL,
    applicationName: 'gw-test',
  });
  const inTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
    runWithTenantContext(
      {
        tenantId,
        cellId: CELL,
        actor: { type: 'system', id: 'test' },
        correlationId: `corr-${suffix}`,
      },
      fn,
    );
  await inTenant(tenants.a, () => bootstrapTenantAccess(identityDb, alice, 'Alice'));
  await inTenant(tenants.b, () => bootstrapTenantAccess(identityDb, bob, 'Bob'));
}, 90_000);

afterAll(async () => {
  await gateway?.stop();
  await audit?.stop();
  await identity?.stop();
  await tenancy?.shutdown();
  await identityDb?.close();
  const owner = new Database({
    connectionString: required('TEST_IDENTITY_DB_OWNER_URL'),
    cellId: CELL,
    applicationName: 'cleanup',
  });
  await owner.withPlatformTransaction((tx) =>
    tx.execute(sql`DELETE FROM auth_user WHERE "email" LIKE ${`%-${suffix}@example.test`}`),
  );
  await owner.close();
  await tenancyOwner.query('DELETE FROM tenants WHERE slug LIKE $1', [`gw-%-${suffix}`]);
  await tenancyOwner.end();
});

let aliceCookie = '';
let bobCookie = '';
let invitationToken = '';

describe('edge', () => {
  it('answers health checks with security headers and a correlation ID', async () => {
    const response = await send('GET', '/healthz', {
      headers: { 'x-correlation-id': 'client-corr-123' },
    });
    expect(response.status).toBe(200);
    expect(response.headers['x-correlation-id']).toBe('client-corr-123');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    const invalid = await send('GET', '/healthz', {
      headers: { 'x-correlation-id': 'bad id<script>' },
    });
    expect(invalid.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect((await send('GET', '/readyz')).status).toBe(200);
  });

  it('refuses unknown hosts, inactive organisations and other cells', async () => {
    for (const host of [`nobody-${suffix}.${BASE}`, '127.0.0.1', 'evil.example']) {
      const response = await send('GET', '/v1/me', { host });
      expect(response.status, host).toBe(404);
      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.body['correlationId']).toBeTruthy();
    }
    expect((await send('GET', '/v1/me', { host: `${slugs.off}.${BASE}` })).status).toBe(422);
    expect((await send('GET', '/v1/me', { host: `${slugs.far}.${BASE}` })).status).toBe(404);
  });

  it('refuses cross-site state changes', async () => {
    const evil = await send('POST', '/v1/auth/email-otp/send-verification-otp', {
      body: { email: alice, type: 'sign-in' },
      headers: { origin: 'https://evil.example' },
    });
    expect(evil.status).toBe(403);
    const crossSite = await send('POST', '/v1/invitations/accept', {
      body: { token: 'x'.repeat(43) },
      headers: { origin: '', 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSite.status).toBe(403);
  });
});

describe('sessions and tenants', () => {
  it('signs in through the gateway and returns the person for this organisation', async () => {
    aliceCookie = await signIn(alice);
    const me = await send('GET', '/v1/me', { cookie: aliceCookie });
    expect(me.status).toBe(200);
    expect(me.body['user']).toMatchObject({ email: alice });
    expect(me.body['tenant']).toMatchObject({ tenantId: tenants.a, slug: slugs.a });
    expect(me.body['stepUpRequired']).toBe(true);
    expect(me.body['roleKeys']).toEqual([]);
    // No subscription yet, so no modules.
    expect(me.body['entitlements']).toEqual([]);
  });

  it('requires a session and membership of the organisation', async () => {
    expect((await send('GET', '/v1/me')).status).toBe(401);
    expect(
      (await send('GET', '/v1/me', { cookie: 'bloomonn.session_token=forged.value' })).status,
    ).toBe(401);
    expect((await send('GET', '/v1/me', { host: HOST_B, cookie: aliceCookie })).status).toBe(403);
  });

  it('checks x-tenant-id against the host and accepts it on the platform host', async () => {
    const mismatch = await send('GET', '/v1/me', {
      cookie: aliceCookie,
      headers: { 'x-tenant-id': tenants.b },
    });
    expect(mismatch.status).toBe(400);
    expect((await send('GET', '/v1/me', { host: BASE, cookie: aliceCookie })).status).toBe(400);
    const viaHeader = await send('GET', '/v1/me', {
      host: BASE,
      cookie: aliceCookie,
      headers: { 'x-tenant-id': tenants.a },
    });
    expect(viaHeader.status).toBe(200);
    const foreign = await send('GET', '/v1/me', {
      host: BASE,
      cookie: aliceCookie,
      headers: { 'x-tenant-id': tenants.b },
    });
    expect(foreign.status).toBe(403);
  });

  it("lists only the person's organisations for the switcher", async () => {
    const response = await send('GET', '/v1/me/tenants', { host: BASE, cookie: aliceCookie });
    expect(response.status).toBe(200);
    expect(response.body['tenants']).toEqual([
      {
        tenantId: tenants.a,
        slug: slugs.a,
        displayName: `Org ${slugs.a}`,
        url: `http://${HOST_A}`,
      },
    ]);
    expect((await send('GET', '/v1/me/tenants', { host: BASE })).status).toBe(401);
  });
});

describe('permissions and invitations', () => {
  it('asks for a second factor before privileged actions', async () => {
    const response = await send('POST', '/v1/invitations', {
      cookie: aliceCookie,
      body: { email: carol, roleKeys: ['employee'] },
    });
    expect(response.status).toBe(403);
    expect(String(response.body['detail'])).toContain('second factor');
  });

  it('validates input', async () => {
    aliceCookie = await stepUp(aliceCookie);
    const response = await send('POST', '/v1/invitations', {
      cookie: aliceCookie,
      body: { email: 'not-an-email', roleKeys: [], acceptUrl: 'https://evil.example' },
    });
    expect(response.status).toBe(400);
    const fields = (response.body['fieldViolations'] as { field: string }[]).map((v) => v.field);
    expect(fields).toEqual(expect.arrayContaining(['email', 'roleKeys']));
  });

  it('invites by email with a link on the organisation address', async () => {
    const response = await send('POST', '/v1/invitations', {
      cookie: aliceCookie,
      body: { email: carol, roleKeys: ['employee'] },
    });
    expect(response.status).toBe(201);
    expect(response.body['invitationId']).toMatch(/^[0-9a-f-]{36}$/);
    const link = new URL(/(http:\/\/\S+)/.exec(email.lastTo(carol).text)?.[1] ?? '');
    expect(link.host).toBe(HOST_A);
    expect(link.pathname).toBe('/invitations/accept');
    invitationToken = link.searchParams.get('token') ?? '';
  });

  it('lets the invitee accept and then applies their narrower role', async () => {
    const carolCookie = await signIn(carol);
    const accepted = await send('POST', '/v1/invitations/accept', {
      cookie: carolCookie,
      body: { token: invitationToken },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body['roleKeys']).toEqual(['employee']);
    expect((await send('GET', '/v1/me', { cookie: carolCookie })).body['roleKeys']).toEqual([
      'employee',
    ]);
    expect((await send('GET', '/v1/audit-events', { cookie: carolCookie })).status).toBe(403);
  });
});

describe('audit trail', () => {
  it("shows an organisation's own events, recorded through Kafka, and verifies the chain", async () => {
    const expected = [
      'identity.tenant_access.bootstrapped',
      'identity.invitation.created',
      'identity.membership.created',
    ];
    const deadline = Date.now() + 45_000;
    let events: { eventType: string; payload: Record<string, unknown> }[] = [];
    while (Date.now() < deadline) {
      const response = await send('GET', '/v1/audit-events?eventTypePrefix=identity.', {
        cookie: aliceCookie,
      });
      expect(response.status).toBe(200);
      events = response.body['events'] as typeof events;
      const seen = new Set(events.map((e) => e.eventType));
      if (expected.every((type) => seen.has(type))) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(events.map((e) => e.eventType)).toEqual(expect.arrayContaining(expected));
    const verification = await send('GET', '/v1/audit-events/verification', {
      cookie: aliceCookie,
    });
    expect(verification.body).toMatchObject({ valid: true, firstInvalidSeq: null });

    bobCookie = await stepUp(await signIn(bob, HOST_B), HOST_B);
    const bobs = await send('GET', '/v1/audit-events', { host: HOST_B, cookie: bobCookie });
    expect(bobs.status).toBe(200);
    const types = (bobs.body['events'] as { eventType: string }[]).map((e) => e.eventType);
    expect(types).not.toContain('identity.invitation.created');
  }, 60_000);

  it('refuses unknown query parameters', async () => {
    expect((await send('GET', '/v1/audit-events?tenantId=x', { cookie: aliceCookie })).status).toBe(
      400,
    );
  });
});

describe('control plane', () => {
  const olga = `olga-${suffix}@example.test`;
  const dana = `dana-${suffix}@example.test`;
  const newSlug = `new-${suffix}`;
  const HOST_NEW = `${newSlug}.${BASE}`;
  const planKey = `gw_plan_${suffix}`;
  let operator = '';
  let owner = '';
  let tenantId = '';
  const console = (
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) =>
    send(method, `/v1/platform${path}`, {
      host: CONSOLE,
      cookie: operator,
      ...(body === undefined ? {} : { body }),
      ...(headers ? { headers } : {}),
    });

  it('opens only on the console address, to operators with a second factor', async () => {
    const identityOwner = new pg.Client({
      connectionString: required('TEST_IDENTITY_DB_OWNER_URL'),
    });
    await identityOwner.connect();
    await identityOwner.query(
      `WITH person AS (INSERT INTO auth_user ("name", "email", "emailVerified") VALUES ('Olga', $1, false) RETURNING "id")
       INSERT INTO platform_operators (user_id, role, changed_by) SELECT "id", 'admin', 'test' FROM person`,
      [olga],
    );
    await identityOwner.end();

    operator = await signIn(olga, CONSOLE);
    const before = await console('GET', '/me');
    expect(before.body).toMatchObject({ stepUpRequired: true, permissions: [] });
    expect((await console('GET', '/tenants')).status).toBe(403);
    operator = await stepUp(operator, CONSOLE);
    expect((await console('GET', '/tenants')).status).toBe(200);

    // The same routes do not exist elsewhere, and a tenant owner is nobody here.
    for (const host of [HOST_A, BASE]) {
      const elsewhere = await send('GET', '/v1/platform/tenants', { host, cookie: operator });
      expect(elsewhere.status, host).toBe(404);
    }
    const tenantOwner = await send('GET', '/v1/platform/tenants', {
      host: CONSOLE,
      cookie: aliceCookie,
    });
    expect(tenantOwner.status).toBe(403);
    expect((await send('GET', '/v1/platform/me', { host: CONSOLE })).status).toBe(401);
    const header = await send('GET', '/v1/platform/me', {
      host: CONSOLE,
      cookie: operator,
      headers: { 'x-tenant-id': tenants.a },
    });
    expect(header.status).toBe(400);
  });

  it('sets up an organisation end to end, and its owner signs in', async () => {
    const plan = await console('PUT', `/plans/${planKey}`, {
      name: 'Gateway plan',
      status: 'active',
      minSeats: 1,
      prices: [{ currency: 'INR', interval: 'month', unitAmountMinor: '10000' }],
      entitlementKeys: ['module.people'],
    });
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    const body = {
      slug: newSlug,
      displayName: 'New Works',
      defaultDataRegion: 'ap-south-1',
      ownerEmail: dana,
      ownerName: 'Dana',
      country: 'IN',
      planKey,
      currency: 'INR',
      interval: 'month',
      seats: 5,
      trialDays: 0,
    };
    expect((await console('POST', '/tenants', body)).status).toBe(400);
    const key = { 'idempotency-key': randomBytes(16).toString('hex') };
    const created = await console('POST', '/tenants', body, key);
    expect(created.status, JSON.stringify(created.body)).toBe(202);
    tenantId = (created.body['tenant'] as { tenantId: string }).tenantId;
    const again = await console('POST', '/tenants', body, key);
    expect((again.body['tenant'] as { tenantId: string }).tenantId).toBe(tenantId);

    await expect
      .poll(
        async () =>
          (
            (await console('GET', `/tenants/${tenantId}`)).body['provisioning'] as {
              status: string;
            }
          ).status,
        { timeout: 15_000, interval: 300 },
      )
      .toBe('succeeded');
    expect(email.lastTo(dana).text).toContain(`http://${HOST_NEW}/`);

    // From their own network: sign-in attempts are limited per client address.
    const ip = randomNet();
    owner = await stepUp(await signIn(dana, HOST_NEW, ip), HOST_NEW, ip);
    const me = await send('GET', '/v1/me', { host: HOST_NEW, cookie: owner });
    expect(me.body).toMatchObject({ roleKeys: ['owner'], entitlements: ['module.people'] });
  });

  it('shows the owner their own plan and invoices, and lets only them change it', async () => {
    const mine = (method: string, path: string, body?: unknown) =>
      send(method, `/v1/billing${path}`, {
        host: HOST_NEW,
        cookie: owner,
        ...(body === undefined ? {} : { body }),
      });
    const overview = await mine('GET', '');
    expect(overview.body['subscription']).toMatchObject({
      status: 'active',
      interval: 'month',
      seats: 5,
      unitAmountMinor: '10000',
    });
    const { version } = overview.body['subscription'] as { version: number };
    const preview = await mine('POST', '/subscription/preview', {
      planKey,
      interval: 'month',
      seats: 6,
      version,
    });
    expect(preview.body).toMatchObject({ effective: 'now', dueNowMinor: '10000' });
    const list = await mine('GET', '/invoices');
    expect(list.body['invoices']).toHaveLength(1);
    expect(list.body['nextPageToken']).toBeNull();

    const outsider = await send('GET', '/v1/billing', { host: HOST_NEW, cookie: aliceCookie });
    expect(outsider.status).toBe(403);
    expect((await send('GET', '/v1/billing', { host: CONSOLE, cookie: operator })).status).toBe(
      400,
    );
  });

  it('accepts a signed Stripe webhook over the exact bytes and refuses a changed one', async () => {
    const list = await send('GET', '/v1/billing/invoices', { host: HOST_NEW, cookie: owner });
    const invoice = (list.body['invoices'] as { invoiceId: string; totalMinor: string }[])[0];
    const at = Math.floor(Date.now() / 1000);
    const event = {
      type: 'checkout.session.completed',
      created: at,
      data: {
        object: {
          id: `cs_${suffix}`,
          payment_status: 'paid',
          payment_intent: `pi_gw_${suffix}`,
          amount_total: Number(invoice?.totalMinor),
          currency: 'inr',
          metadata: { bloomonn_tenant_id: tenantId, bloomonn_invoice_id: invoice?.invoiceId },
        },
      },
    };
    const v1 = createHmac('sha256', STRIPE_SECRET)
      .update(`${at}.${JSON.stringify(event)}`)
      .digest('hex');
    // As Stripe calls it: server to server, without an Origin header's browser meaning.
    const post = (body: unknown) =>
      send('POST', '/v1/webhooks/stripe', {
        host: BASE,
        body,
        headers: { 'stripe-signature': `t=${at},v1=${v1}` },
      });
    expect((await post({ ...event, created: at + 1 })).status).toBe(401);
    expect((await post(event)).status).toBe(200);
    const paid = await send('GET', `/v1/billing/invoices/${invoice?.invoiceId}`, {
      host: HOST_NEW,
      cookie: owner,
    });
    expect((paid.body['invoice'] as { status: string }).status).toBe('paid');
  });

  it('suspends and reactivates, and records who did it in the organisation audit log', async () => {
    const reason = { reason: 'Requested by the owner' };
    expect((await console('POST', `/tenants/${tenantId}/suspension`, reason)).status).toBe(200);
    expect((await send('GET', '/v1/me', { host: HOST_NEW, cookie: owner })).status).toBe(422);
    expect((await console('POST', `/tenants/${tenantId}/reactivation`, reason)).status).toBe(200);
    expect((await send('GET', '/v1/me', { host: HOST_NEW, cookie: owner })).status).toBe(200);

    await expect
      .poll(
        async () => {
          const log = await send(
            'GET',
            '/v1/audit-events?eventTypePrefix=tenancy.tenant.&pageSize=50',
            { host: HOST_NEW, cookie: owner },
          );
          const events = log.body['events'] as { eventType: string; actorId: string }[];
          return events
            .filter((event) => event.actorId.startsWith('operator:'))
            .map((event) => event.eventType)
            .sort();
        },
        { timeout: 20_000, interval: 500 },
      )
      .toEqual(['tenancy.tenant.reactivated', 'tenancy.tenant.suspended']);
  });
});

describe('rate limits', () => {
  it('limits requests per client network and says when to retry', async () => {
    const ip = randomNet();
    let last: Response | undefined;
    for (let i = 0; i < 201; i += 1) last = await send('GET', '/v1/me/tenants', { host: BASE, ip });
    expect(last?.status).toBe(429);
    expect(Number(last?.headers['retry-after'])).toBeGreaterThan(0);
    expect(last?.headers['ratelimit-remaining']).toBe('0');
    expect((await send('GET', '/v1/me/tenants', { host: BASE, ip: randomNet() })).status).toBe(401);
  }, 60_000);
});
