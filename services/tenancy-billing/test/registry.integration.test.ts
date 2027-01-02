/**
 * Runs the real service (NestJS gRPC) against PostgreSQL and calls it as the gateway would.
 * Needs the local stack and:
 *   TEST_DB_OWNER_URL  postgres://tenancy_owner:...@127.0.0.1:5432/tenancy
 *   TEST_DB_APP_URL    postgres://tenancy_app:...@127.0.0.1:5432/tenancy
 *   TEST_KAFKA_BROKERS 127.0.0.1:9092
 */
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { protoPath as healthProtoPath } from 'grpc-health-check';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findRowLevelSecurityViolations, Migrator } from '@bloomonn/db';
import { createLogger } from '@bloomonn/observability';
import { loadConfig, type GrpcService } from '@bloomonn/service-kit';
import { tenancyEnvSchema } from '../src/config.js';
import { createTenancyService, HEALTH_SERVICE_NAME } from '../src/server.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const ownerUrl = required('TEST_DB_OWNER_URL');
const appUrl = required('TEST_DB_APP_URL');
const suffix = randomBytes(4).toString('hex');
const BASE = 'bloomonn.test';
/** Settings the service needs to start; nothing here calls identity or sends email. */
const baseEnv = {
  NODE_ENV: 'test',
  CELL_ID: 'cell-test',
  GRPC_INSECURE_LOCAL: 'true',
  PLATFORM_BASE_DOMAIN: BASE,
  LOG_LEVEL: 'fatal',
  KAFKA_BROKERS: required('TEST_KAFKA_BROKERS'),
  KAFKA_REPLICATION_FACTOR: '1',
  IDENTITY_GRPC_ADDRESS: '127.0.0.1:1',
  EMAIL_TRANSPORT: 'smtp',
  EMAIL_FROM: 'Bloomonn <no-reply@bloomonn.test>',
  SMTP_HOST: '127.0.0.1',
  BILLING_ISSUER_NAME: 'Test Issuer',
  BILLING_ISSUER_ADDRESS: '1 Test Street',
};
const here = dirname(fileURLToPath(import.meta.url));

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

type Unary = (
  request: object,
  callback: (error: grpc.ServiceError | null, response?: Record<string, unknown>) => void,
) => void;

function promisify(client: grpc.Client, method: string) {
  const fn = (client as unknown as Record<string, Unary>)[method];
  if (!fn) throw new Error(`no method ${method}`);
  return (request: object) =>
    new Promise<Record<string, unknown>>((resolve, reject) =>
      fn.call(client, request, (error, response) =>
        error ? reject(error) : resolve(response ?? {}),
      ),
    );
}

const owner = new pg.Client({ connectionString: ownerUrl });
let service: GrpcService;
let registry: grpc.Client;
let health: grpc.Client;
const tenants = { active: '', suspended: '' };
const slugs = { active: `acme-${suffix}`, suspended: `paused-${suffix}` };
const domains = { verified: `hr.acme-${suffix}.example`, unverified: `hr.other-${suffix}.example` };

beforeAll(async () => {
  await new Migrator({
    connectionString: ownerUrl,
    directory: join(here, '..', 'migrations'),
  }).up();
  await owner.connect();
  const insert = async (slug: string, status: string): Promise<string> => {
    const result = await owner.query<{ tenant_id: string }>(
      `INSERT INTO tenants (slug, display_name, status, cell_id, default_data_region)
       VALUES ($1, $2, $3, 'cell-test', 'ap-south-1') RETURNING tenant_id`,
      [slug, `Tenant ${slug}`, status],
    );
    const id = result.rows[0]?.tenant_id;
    if (!id) throw new Error('tenant insert returned no row');
    return id;
  };
  tenants.active = await insert(slugs.active, 'active');
  tenants.suspended = await insert(slugs.suspended, 'suspended');
  await owner.query(
    `INSERT INTO tenant_domains (hostname, tenant_id, verified_at) VALUES ($1, $2, now()), ($3, $2, NULL)`,
    [domains.verified, tenants.active, domains.unverified],
  );

  const port = await freePort();
  const config = loadConfig(tenancyEnvSchema, { ...baseEnv, DATABASE_URL: appUrl });
  service = await createTenancyService(config, createLogger({ service: 'test', level: 'fatal' }), {
    url: `127.0.0.1:${port}`,
    workers: false,
  });
  await service.start();

  const contractsProto = fileURLToPath(
    import.meta.resolve('@bloomonn/contracts/proto/platform/tenancy/v1/tenancy.proto'),
  );
  const definition = protoLoader.loadSync([contractsProto, healthProtoPath], {
    longs: String,
    enums: String,
    defaults: true,
  });
  const loaded = grpc.loadPackageDefinition(definition) as unknown as {
    platform: { tenancy: { v1: { TenantRegistryService: grpc.ServiceClientConstructor } } };
    grpc: { health: { v1: { Health: grpc.ServiceClientConstructor } } };
  };
  const credentials = grpc.credentials.createInsecure();
  registry = new loaded.platform.tenancy.v1.TenantRegistryService(`127.0.0.1:${port}`, credentials);
  health = new loaded.grpc.health.v1.Health(`127.0.0.1:${port}`, credentials);
});

afterAll(async () => {
  registry?.close();
  health?.close();
  await service?.shutdown();
  await owner.query(`DELETE FROM tenants WHERE slug IN ($1, $2)`, [slugs.active, slugs.suspended]);
  await owner.end();
});

describe('tenant registry over gRPC', () => {
  it('resolves a tenant subdomain, whatever the case and port', async () => {
    const response = await promisify(
      registry,
      'resolveTenantByHost',
    )({
      host: `${slugs.active.toUpperCase()}.Bloomonn.Test:443`,
    });
    expect(response['tenant']).toEqual({
      tenantId: tenants.active,
      slug: slugs.active,
      displayName: `Tenant ${slugs.active}`,
      status: 'TENANT_STATUS_ACTIVE',
      cellId: 'cell-test',
      defaultDataRegion: 'ap-south-1',
    });
  });

  it('resolves a verified custom domain only', async () => {
    const response = await promisify(registry, 'resolveTenantByHost')({ host: domains.verified });
    expect((response['tenant'] as { tenantId: string }).tenantId).toBe(tenants.active);
    await expect(
      promisify(registry, 'resolveTenantByHost')({ host: domains.unverified }),
    ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
  });

  it('returns suspended tenants with their status, for the gateway to refuse', async () => {
    const response = await promisify(
      registry,
      'resolveTenantByHost',
    )({
      host: `${slugs.suspended}.${BASE}`,
    });
    expect((response['tenant'] as { status: string }).status).toBe('TENANT_STATUS_SUSPENDED');
  });

  it('answers NOT_FOUND for unknown, reserved and platform hosts', async () => {
    for (const host of [`nobody-${suffix}.${BASE}`, `www.${BASE}`, BASE, `a.b.${BASE}`]) {
      await expect(
        promisify(registry, 'resolveTenantByHost')({ host }),
        host,
      ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
    }
  });

  it('answers INVALID_ARGUMENT for malformed hosts, with the field named', async () => {
    const error = await promisify(
      registry,
      'resolveTenantByHost',
    )({ host: '127.0.0.1' }).catch((e: grpc.ServiceError) => e);
    expect(error).toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    expect((error as grpc.ServiceError).metadata.get('x-error-code')).toEqual(['INVALID_ARGUMENT']);
  });

  it('gets a tenant by ID and answers NOT_FOUND or INVALID_ARGUMENT otherwise', async () => {
    const response = await promisify(registry, 'getTenant')({ tenantId: tenants.active });
    expect((response['tenant'] as { slug: string }).slug).toBe(slugs.active);
    await expect(
      promisify(registry, 'getTenant')({ tenantId: '00000000-0000-4000-8000-000000000000' }),
    ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
    await expect(promisify(registry, 'getTenant')({ tenantId: 'nope' })).rejects.toMatchObject({
      code: grpc.status.INVALID_ARGUMENT,
    });
  });

  it('reports SERVING on the standard gRPC health service', async () => {
    const overall = await promisify(health, 'check')({ service: '' });
    const registryHealth = await promisify(health, 'check')({ service: HEALTH_SERVICE_NAME });
    expect(overall['status']).toBe('SERVING');
    expect(registryHealth['status']).toBe('SERVING');
  });
});

describe('registry database safety', () => {
  it('lets the runtime role change a status, never an address, a cell or the list itself', async () => {
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      for (const statement of [
        `UPDATE tenants SET slug = 'stolen-${suffix}'`,
        `UPDATE tenants SET cell_id = 'cell-other'`,
        `DELETE FROM tenants`,
        `INSERT INTO tenant_domains (hostname, tenant_id) VALUES ('x.example', '${tenants.active}')`,
      ]) {
        await expect(app.query(statement), statement).rejects.toMatchObject({ code: '42501' });
      }
    } finally {
      await app.end();
    }
  });

  it('passes the RLS audit: registry tables are explicitly platform scope', async () => {
    const violations = await findRowLevelSecurityViolations(ownerUrl);
    expect(violations.filter((v) => /\.(tenants|tenant_domains)$/.test(v.table))).toEqual([]);
  });

  it('refuses to start with the owner role', async () => {
    const config = loadConfig(tenancyEnvSchema, { ...baseEnv, DATABASE_URL: ownerUrl });
    await expect(
      createTenancyService(config, createLogger({ service: 'test', level: 'fatal' })),
    ).rejects.toThrow(/owns tables/);
  });

  it('enforces slug and region formats in the database too', async () => {
    await expect(
      owner.query(
        `INSERT INTO tenants (slug, display_name, cell_id, default_data_region)
         VALUES ('Bad_Slug', 'x', 'cell-test', 'ap-south-1')`,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      owner.query(
        `INSERT INTO tenants (slug, display_name, cell_id, default_data_region)
         VALUES ('ok-${suffix}', 'x', 'cell-test', 'mumbai')`,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
