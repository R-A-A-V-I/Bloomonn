/**
 * Runs the real identity service (Better Auth HTTP API + NestJS gRPC) against PostgreSQL, with two
 * tenants, and walks the sign-in, step-up, invitation and isolation paths end to end.
 * Needs the local stack and:
 *   TEST_IDENTITY_DB_OWNER_URL  postgres://identity_owner:...@127.0.0.1:5432/identity
 *   TEST_IDENTITY_DB_APP_URL    postgres://identity_app:...@127.0.0.1:5432/identity
 */
import 'reflect-metadata';
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { contextToMetadata } from '@bloomonn/grpc';
import { Database, findRowLevelSecurityViolations, Migrator, sql } from '@bloomonn/db';
import { createLogger } from '@bloomonn/observability';
import { loadConfig } from '@bloomonn/service-kit';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { bootstrapTenantAccess } from '../src/bootstrap.js';
import { identityEnvSchema } from '../src/config.js';
import type { EmailMessage, EmailSender } from '@bloomonn/email';
import { createIdentityService, type IdentityRuntime } from '../src/server.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const ownerUrl = required('TEST_IDENTITY_DB_OWNER_URL');
const appUrl = required('TEST_IDENTITY_DB_APP_URL');
const here = dirname(fileURLToPath(import.meta.url));
const suffix = randomBytes(4).toString('hex');
const BASE = 'bloomonn.test';
const CELL = 'cell-test';
const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const HOST_A = `acme-${suffix}.${BASE}`;
const alice = `alice-${suffix}@example.test`;
const bob = `bob-${suffix}@example.test`;
const carol = `carol-${suffix}@example.test`;
// A fresh client address per run, so earlier runs' rate-limit counters do not apply.
const CLIENT_IP = `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::7`;

/** Captures mail instead of sending it. */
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

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as authenticator apps compute it. */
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
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, '0');
}

const email = new CapturingEmail();
let runtime: IdentityRuntime;
let httpBase: string;
let client: grpc.Client;
let appDb: Database;

async function authPost(path: string, body: unknown, cookie?: string, host = HOST_A) {
  return fetch(`${httpBase}/v1/auth${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: `http://${host}`,
      'x-forwarded-host': host,
      'x-forwarded-proto': 'http',
      'x-forwarded-for': CLIENT_IP,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

function sessionCookie(response: Response): string {
  const cookies = response.headers.getSetCookie();
  const session = cookies.find((c) => c.startsWith('bloomonn.session_token='));
  if (!session) throw new Error(`no session cookie (status ${response.status})`);
  return session.split(';')[0] ?? '';
}

async function signIn(address: string): Promise<string> {
  const sent = await authPost('/email-otp/send-verification-otp', {
    email: address,
    type: 'sign-in',
  });
  expect(sent.status).toBe(200);
  const code = /(\d{6})/.exec(email.lastTo(address).subject)?.[1];
  if (!code) throw new Error('no code in email');
  return sessionCookie(await authPost('/sign-in/email-otp', { email: address, otp: code }));
}

type Reply = Record<string, unknown>;
function call(method: string, tenantId: string | undefined, request: object): Promise<Reply> {
  const invoke = (metadata: grpc.Metadata) =>
    new Promise<Reply>((resolve, reject) => {
      const fn = (client as unknown as Record<string, (...args: unknown[]) => void>)[method];
      if (!fn) throw new Error(`no method ${method}`);
      fn.call(client, request, metadata, (error: grpc.ServiceError | null, response?: Reply) =>
        error ? reject(error) : resolve(response ?? {}),
      );
    });
  if (!tenantId) return invoke(new grpc.Metadata());
  if (tenantId === 'current') return invoke(contextToMetadata());
  return runWithTenantContext(
    {
      tenantId,
      cellId: CELL,
      actor: { type: 'service', id: 'gateway' },
      correlationId: `corr-${suffix}-${randomBytes(3).toString('hex')}`,
    },
    () => invoke(contextToMetadata()),
  );
}

/** A call from another service, as provisioning makes it. */
function callAs(actorId: string, tenantId: string, method: string, request: object) {
  return runWithTenantContext(
    {
      tenantId,
      cellId: CELL,
      actor: { type: 'service', id: actorId },
      correlationId: `corr-${suffix}`,
    },
    () => call(method, 'current', request),
  );
}

function inTenant<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return runWithTenantContext(
    {
      tenantId,
      cellId: CELL,
      actor: { type: 'system', id: 'test' },
      correlationId: `corr-${suffix}`,
    },
    fn,
  );
}

beforeAll(async () => {
  await new Migrator({
    connectionString: ownerUrl,
    directory: join(here, '..', 'migrations'),
  }).up();
  const [grpcPort, httpPort] = [await freePort(), await freePort()];
  const config = loadConfig(identityEnvSchema, {
    NODE_ENV: 'test',
    CELL_ID: CELL,
    DATABASE_URL: appUrl,
    GRPC_INSECURE_LOCAL: 'true',
    KAFKA_BROKERS: required('TEST_KAFKA_BROKERS'),
    PLATFORM_BASE_DOMAIN: BASE,
    AUTH_SECRET: randomBytes(32).toString('hex'),
    EMAIL_FROM: 'Bloomonn <no-reply@example.test>',
    LOG_LEVEL: 'fatal',
  });
  runtime = await createIdentityService(
    config,
    createLogger({
      service: 'test',
      level: process.env['TEST_LOG_LEVEL'] === 'debug' ? 'debug' : 'fatal',
    }),
    {
      grpcUrl: `127.0.0.1:${grpcPort}`,
      httpAddress: `127.0.0.1:${httpPort}`,
      email,
    },
  );
  await runtime.start();
  httpBase = `http://127.0.0.1:${httpPort}`;

  appDb = new Database({
    connectionString: appUrl,
    cellId: CELL,
    applicationName: 'identity-test',
  });
  await inTenant(TENANT_A, () => bootstrapTenantAccess(appDb, alice, 'Alice'));
  await inTenant(TENANT_B, () => bootstrapTenantAccess(appDb, bob, 'Bob'));

  const proto = fileURLToPath(
    import.meta.resolve('@bloomonn/contracts/proto/platform/identity/v1/identity.proto'),
  );
  const loaded = grpc.loadPackageDefinition(
    protoLoader.loadSync(proto, { longs: String, enums: String, defaults: true }),
  ) as unknown as {
    platform: { identity: { v1: { IdentityService: grpc.ServiceClientConstructor } } };
  };
  client = new loaded.platform.identity.v1.IdentityService(
    `127.0.0.1:${grpcPort}`,
    grpc.credentials.createInsecure(),
  );
}, 30_000);

afterAll(async () => {
  client?.close();
  await runtime?.stop();
  // Logins are platform data; remove this run's people (memberships cascade).
  const owner = new Database({
    connectionString: ownerUrl,
    cellId: CELL,
    applicationName: 'cleanup',
  });
  await owner.withPlatformTransaction((tx) =>
    tx.execute(sql`DELETE FROM auth_user WHERE "email" LIKE ${`%-${suffix}@example.test`}`),
  );
  await owner.close();
  await appDb?.close();
});

let aliceCookie = '';
let carolCookie = '';
let invitationToken = '';

describe('sign-in and step-up', () => {
  it('signs in with an emailed code and records the method on the session', async () => {
    aliceCookie = await signIn(alice);
    const principal = await call('resolvePrincipal', TENANT_A, { cookieHeader: aliceCookie });
    expect(principal['user']).toMatchObject({ email: alice, name: 'Alice' });
    expect(principal['session']).toMatchObject({ amr: ['otp'], mfaSatisfied: false });
  });

  it('withholds privileged roles until the session has a second factor', async () => {
    const principal = await call('resolvePrincipal', TENANT_A, { cookieHeader: aliceCookie });
    expect(principal['roleKeys']).toEqual([]);
    expect(principal['grants']).toEqual([]);
    expect(principal['stepUpRequired']).toBe(true);
  });

  it('steps up with an authenticator app code and then grants the owner role', async () => {
    const enabled = await authPost('/two-factor/enable', {}, aliceCookie);
    expect(enabled.status).toBe(200);
    const { totpURI } = (await enabled.json()) as { totpURI: string };
    const secret = new URL(totpURI).searchParams.get('secret') ?? '';
    const verified = await authPost('/two-factor/verify-totp', { code: totp(secret) }, aliceCookie);
    expect(verified.status).toBe(200);
    aliceCookie = sessionCookie(verified);

    const principal = await call('resolvePrincipal', TENANT_A, { cookieHeader: aliceCookie });
    expect(principal['session']).toMatchObject({ amr: ['otp', 'totp'], mfaSatisfied: true });
    expect(principal['roleKeys']).toEqual(['owner']);
    expect(principal['stepUpRequired']).toBe(false);
    expect(principal['grants']).toContainEqual({ permission: 'member:invite', scope: 'tenant' });
  });

  it('needs a second-factor session to change second factors once one exists', async () => {
    const emailOnly = await signIn(alice);
    for (const path of [
      '/two-factor/disable',
      '/two-factor/generate-backup-codes',
      '/two-factor/enable',
    ]) {
      const refused = await authPost(path, {}, emailOnly);
      expect(refused.status, path).toBe(403);
    }
    const registerOptions = await fetch(`${httpBase}/v1/auth/passkey/generate-register-options`, {
      headers: {
        origin: `http://${HOST_A}`,
        'x-forwarded-host': HOST_A,
        'x-forwarded-for': CLIENT_IP,
        cookie: emailOnly,
      },
    });
    expect(registerOptions.status).toBe(403);

    const allowed = await authPost('/two-factor/generate-backup-codes', {}, aliceCookie);
    expect(allowed.status).toBe(200);
    expect(
      ((await allowed.json()) as { backupCodes: string[] }).backupCodes.length,
    ).toBeGreaterThan(0);
  });

  it('rejects a missing or forged session', async () => {
    await expect(call('resolvePrincipal', TENANT_A, { cookieHeader: '' })).rejects.toMatchObject({
      code: grpc.status.UNAUTHENTICATED,
    });
    await expect(
      call('resolvePrincipal', TENANT_A, { cookieHeader: 'bloomonn.session_token=forged.value' }),
    ).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('does not let a person use a session in a tenant they do not belong to', async () => {
    await expect(
      call('resolvePrincipal', TENANT_B, { cookieHeader: aliceCookie }),
    ).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
  });

  it('requires tenant context for tenant calls', async () => {
    await expect(
      call('resolvePrincipal', undefined, { cookieHeader: aliceCookie }),
    ).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('does not create accounts from the sign-in form (no self sign-up)', async () => {
    const stranger = `stranger-${suffix}@example.test`;
    const sent = await authPost('/email-otp/send-verification-otp', {
      email: stranger,
      type: 'sign-in',
    });
    expect(sent.status).toBeLessThan(500);
    expect(email.sent.some((m) => m.to === stranger)).toBe(false);
  });
});

describe('platform operators', () => {
  const operatorCli = (...args: string[]) =>
    spawnSync(process.execPath, [join(here, '..', 'dist', 'operator-cli.js'), ...args], {
      env: { ...process.env, MIGRATIONS_DATABASE_URL: ownerUrl },
      encoding: 'utf8',
    });
  const resolve = (cookieHeader: string) =>
    call('resolveOperator', undefined, { cookieHeader }) as Promise<{
      role: string;
      permissions: string[];
      stepUpRequired: boolean;
    }>;

  it('refuses a tenant owner, even with a second factor', async () => {
    await expect(resolve(aliceCookie)).rejects.toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
  });

  it('opens nothing until the operator has a second factor, then only their role', async () => {
    const olga = `olga-${suffix}@example.test`;
    expect(operatorCli('--email', olga, '--role', 'billing', '--by', 'test').status).toBe(0);
    let cookie = await signIn(olga);
    expect(await resolve(cookie)).toMatchObject({ permissions: [], stepUpRequired: true });
    const enabled = await authPost('/two-factor/enable', {}, cookie);
    const { totpURI } = (await enabled.json()) as { totpURI: string };
    const secret = new URL(totpURI).searchParams.get('secret') ?? '';
    cookie = sessionCookie(
      await authPost('/two-factor/verify-totp', { code: totp(secret) }, cookie),
    );
    expect(await resolve(cookie)).toMatchObject({
      role: 'billing',
      permissions: ['platform_tenant:read', 'platform_billing:manage'],
      stepUpRequired: false,
    });
    // Being an operator gives no access inside any tenant.
    await expect(
      call('resolvePrincipal', TENANT_A, { cookieHeader: cookie }),
    ).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    expect(operatorCli('--email', olga, '--by', 'test', '--disable').status).toBe(0);
    await expect(resolve(cookie)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('never lets the service itself create an operator', async () => {
    await expect(
      appDb.withPlatformTransaction((tx) =>
        tx.execute(sql`INSERT INTO platform_operators (user_id, role, changed_by)
                       SELECT "id", 'admin', 'x' FROM auth_user WHERE "email" = ${alice}`),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('tenant provisioning', () => {
  const tenant = randomUUID();
  const dana = `dana-${suffix}@example.test`;
  const request = { ownerEmail: dana, ownerName: 'Dana' };

  it('sets up roles and the owner once, only for the tenancy service', async () => {
    await expect(callAs('gateway', tenant, 'provisionTenantAccess', request)).rejects.toMatchObject(
      { code: grpc.status.PERMISSION_DENIED },
    );
    const first = await callAs('tenancy-billing', tenant, 'provisionTenantAccess', request);
    const second = await callAs('tenancy-billing', tenant, 'provisionTenantAccess', request);
    expect(second).toEqual(first);
    const events = await inTenant(tenant, () =>
      appDb.withTenantTransaction((tx) =>
        tx.many(z.object({ n: z.number() }), sql`SELECT count(*)::int AS n FROM outbox_events`),
      ),
    );
    expect(events).toEqual([{ n: 1 }]);
    const grants = await inTenant(tenant, () =>
      appDb.withTenantTransaction((tx) =>
        tx.many(
          z.object({ key: z.string() }),
          sql`SELECT r.key FROM role_grants g JOIN roles r USING (tenant_id, role_id)
               WHERE g.permission = 'billing:manage'`,
        ),
      ),
    );
    expect(grants).toEqual([{ key: 'owner' }]);
  });

  it('welcomes an owner on a platform address only', async () => {
    const { ownerUserId } = await callAs(
      'tenancy-billing',
      tenant,
      'provisionTenantAccess',
      request,
    );
    const welcome = (over: object) =>
      callAs('tenancy-billing', tenant, 'sendOwnerWelcome', {
        ownerUserId,
        organisationName: 'Dana Works',
        signInUrl: `http://dana.${BASE}/`,
        ...over,
      });
    await expect(welcome({ signInUrl: 'https://evil.example/' })).rejects.toMatchObject({
      code: grpc.status.INVALID_ARGUMENT,
    });
    await expect(welcome({ ownerUserId: randomUUID() })).rejects.toMatchObject({
      code: grpc.status.NOT_FOUND,
    });
    await welcome({});
    expect(email.lastTo(dana).subject).toBe('Dana Works is ready on Bloomonn');
  });
});

describe('invitations', () => {
  it('lets an owner invite a person and emails a single-use link on the tenant host', async () => {
    const result = await call('createInvitation', TENANT_A, {
      cookieHeader: aliceCookie,
      email: carol.toUpperCase(),
      roleKeys: ['employee'],
      organisationName: 'Acme Corp',
      acceptUrl: `http://${HOST_A}/invite`,
    });
    expect(result['invitationId']).toMatch(/^[0-9a-f-]{36}$/);
    const message = email.lastTo(carol);
    expect(message.subject).toContain('Acme Corp');
    const link = new URL(/(http:\/\/\S+)/.exec(message.text)?.[1] ?? '');
    expect(link.host).toBe(HOST_A);
    invitationToken = link.searchParams.get('token') ?? '';
    expect(invitationToken).toHaveLength(43);
  });

  it('refuses links to hosts outside the platform', async () => {
    await expect(
      call('createInvitation', TENANT_A, {
        cookieHeader: aliceCookie,
        email: `dave-${suffix}@example.test`,
        roleKeys: ['employee'],
        organisationName: 'Acme Corp',
        acceptUrl: 'https://evil.example/invite',
      }),
    ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
  });

  it('does not accept a tenant A invitation on tenant B', async () => {
    carolCookie = await signIn(carol);
    await expect(
      call('acceptInvitation', TENANT_B, { cookieHeader: carolCookie, token: invitationToken }),
    ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
  });

  it('does not accept an invitation for someone else', async () => {
    const bobCookie = await signIn(bob);
    await expect(
      call('acceptInvitation', TENANT_A, { cookieHeader: bobCookie, token: invitationToken }),
    ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
  });

  it('accepts the invitation once, with the invited roles', async () => {
    const accepted = await call('acceptInvitation', TENANT_A, {
      cookieHeader: carolCookie,
      token: invitationToken,
    });
    expect(accepted['roleKeys']).toEqual(['employee']);
    await expect(
      call('acceptInvitation', TENANT_A, { cookieHeader: carolCookie, token: invitationToken }),
    ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });

    const principal = await call('resolvePrincipal', TENANT_A, { cookieHeader: carolCookie });
    expect(principal['roleKeys']).toEqual(['employee']);
    expect(principal['grants']).toEqual([{ permission: 'member:read', scope: 'self' }]);
    expect(principal['stepUpRequired']).toBe(false);
  });

  it('does not let an employee invite anyone', async () => {
    await expect(
      call('createInvitation', TENANT_A, {
        cookieHeader: carolCookie,
        email: `erin-${suffix}@example.test`,
        roleKeys: ['employee'],
        organisationName: 'Acme Corp',
        acceptUrl: `http://${HOST_A}/invite`,
      }),
    ).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
  });

  it('lists only the tenants a person belongs to', async () => {
    const carolTenants = await call('listUserTenants', undefined, { cookieHeader: carolCookie });
    expect(carolTenants['tenants']).toEqual([{ tenantId: TENANT_A, status: 'active' }]);
    await expect(call('listUserTenants', undefined, { cookieHeader: '' })).rejects.toMatchObject({
      code: grpc.status.UNAUTHENTICATED,
    });
  });

  it('writes audit events to the outbox of the right tenant only', async () => {
    const types = z.object({ event_type: z.string() });
    const eventsOf = (tenantId: string) =>
      inTenant(tenantId, () =>
        appDb.withTenantTransaction((tx) =>
          tx.many(
            types,
            sql`SELECT envelope->>'eventType' AS event_type FROM outbox_events ORDER BY created_at`,
          ),
        ),
      );
    const a = (await eventsOf(TENANT_A)).map((e) => e.event_type);
    const b = (await eventsOf(TENANT_B)).map((e) => e.event_type);
    expect(a).toEqual([
      'identity.tenant_access.bootstrapped',
      'identity.invitation.created',
      'identity.membership.created',
    ]);
    expect(b).toEqual(['identity.tenant_access.bootstrapped']);
  });
});

describe('HTTP surface and database safety', () => {
  it('does not expose password sign-up, password sign-in or SSO provider management', async () => {
    for (const path of ['/sign-up/email', '/sign-in/email', '/sso/register', '/sso/providers']) {
      const response = await authPost(path, {}, aliceCookie);
      expect(response.status, path).toBe(404);
    }
    const outside = await fetch(`${httpBase}/anything`);
    expect(outside.status).toBe(404);
    expect((await fetch(`${httpBase}/healthz`)).status).toBe(200);
  });

  it('rate-limits sign-in code requests per client address', async () => {
    const floodIp = `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::9`;
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) {
      const response = await fetch(`${httpBase}/v1/auth/email-otp/send-verification-otp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: `http://${HOST_A}`,
          'x-forwarded-host': HOST_A,
          'x-forwarded-for': floodIp,
        },
        body: JSON.stringify({ email: `flood-${suffix}@example.test`, type: 'sign-in' }),
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it('refuses requests from origins outside the platform', async () => {
    const response = await authPost(
      '/email-otp/send-verification-otp',
      { email: alice, type: 'sign-in' },
      undefined,
      'evil.example',
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it('passes the RLS audit and refuses to start with the owner role', async () => {
    expect(await findRowLevelSecurityViolations(ownerUrl)).toEqual([]);
    const config = loadConfig(identityEnvSchema, {
      NODE_ENV: 'test',
      CELL_ID: CELL,
      DATABASE_URL: ownerUrl,
      GRPC_INSECURE_LOCAL: 'true',
      KAFKA_BROKERS: required('TEST_KAFKA_BROKERS'),
      PLATFORM_BASE_DOMAIN: BASE,
      AUTH_SECRET: randomBytes(32).toString('hex'),
      EMAIL_FROM: 'x <x@example.test>',
    });
    await expect(
      createIdentityService(config, createLogger({ service: 'test', level: 'fatal' }), { email }),
    ).rejects.toThrow(/owns tables/);
  });
});
