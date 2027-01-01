/**
 * Integration tests against a real PostgreSQL. Needs the local stack (infra/docker) running, and:
 *   TEST_DB_OWNER_URL  owner role, e.g. postgres://tenancy_owner:...@127.0.0.1:5432/tenancy
 *   TEST_DB_APP_URL    runtime role, e.g. postgres://tenancy_app:...@127.0.0.1:5432/tenancy
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MissingTenantContextError, runWithTenantContext } from '@bloomonn/tenant-context';
import {
  CellMismatchError,
  Database,
  findRowLevelSecurityViolations,
  MigrationError,
  Migrator,
  sql,
  UnsafeRuntimeRoleError,
} from '../src/index.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const ownerUrl = required('TEST_DB_OWNER_URL');
const appUrl = required('TEST_DB_APP_URL');
const suffix = randomBytes(4).toString('hex');
const table = `it_employees_${suffix}`;
const migrationsTable = `it_migrations_${suffix}`;
const CELL = 'cell-test';
const TENANT_A = randomUUID();
const TENANT_B = randomUUID();

const context = (tenantId: string, cellId = CELL) => ({
  tenantId,
  cellId,
  actor: { type: 'user' as const, id: 'integration-test' },
  correlationId: `corr-${suffix}`,
});

const employee = z.object({ tenant_id: z.string(), name: z.string() });
const setting = z.object({ value: z.string().nullable() });

let directory: string;
let migrator: Migrator;
let app: Database;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'bloomonn-it-'));
  await writeFile(
    join(directory, '0001_create_employees.up.sql'),
    `CREATE TABLE ${table} (
       tenant_id uuid NOT NULL,
       id uuid NOT NULL DEFAULT gen_random_uuid(),
       name text NOT NULL,
       PRIMARY KEY (tenant_id, id)
     );
     ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
     ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
     CREATE POLICY tenant_isolation ON ${table}
       USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
       WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);`,
  );
  await writeFile(join(directory, '0001_create_employees.down.sql'), `DROP TABLE ${table};`);
  migrator = new Migrator({ connectionString: ownerUrl, directory, tableName: migrationsTable });
  app = new Database({
    connectionString: appUrl,
    cellId: CELL,
    applicationName: 'db-integration-test',
    maxConnections: 1,
  });
});

afterAll(async () => {
  await app.close();
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  await owner.query(`DROP TABLE IF EXISTS ${table}`);
  await owner.query(`DROP TABLE IF EXISTS ${migrationsTable}`);
  await owner.end();
});

describe('migrations', () => {
  it('applies pending migrations once', async () => {
    expect(await migrator.up()).toEqual([1]);
    expect(await migrator.up()).toEqual([]);
    const status = await migrator.status();
    expect(status[0]?.appliedAt).toBeInstanceOf(Date);
  });

  it('refuses a migration file edited after it was applied', async () => {
    const path = join(directory, '0001_create_employees.up.sql');
    const original = await import('node:fs/promises').then((fs) => fs.readFile(path, 'utf8'));
    await writeFile(path, `${original}\n-- edited`);
    await expect(migrator.up()).rejects.toThrow(MigrationError);
    await writeFile(path, original);
  });

  it('leaves the new tenant table with RLS enabled, forced and with a policy', async () => {
    const violations = await findRowLevelSecurityViolations(ownerUrl);
    expect(violations.filter((v) => v.table.endsWith(table))).toEqual([]);
  });
});

describe('runtime role safety', () => {
  it('accepts the _app role', async () => {
    await expect(app.assertSafeRuntimeRole()).resolves.toBeUndefined();
  });

  it('rejects the owner role', async () => {
    const owner = new Database({ connectionString: ownerUrl, cellId: CELL, applicationName: 't' });
    await expect(owner.assertSafeRuntimeRole()).rejects.toThrow(UnsafeRuntimeRoleError);
    await owner.close();
  });
});

describe('tenant isolation through row-level security', () => {
  const insert = (tenantId: string, name: string) =>
    runWithTenantContext(context(tenantId), () =>
      app.withTenantTransaction((tx) =>
        tx.execute(
          sql`INSERT INTO ${sql.identifier(table)} (tenant_id, name) VALUES (${tenantId}, ${name})`,
        ),
      ),
    );
  const list = (tenantId: string) =>
    runWithTenantContext(context(tenantId), () =>
      app.withTenantTransaction((tx) =>
        tx.many(employee, sql`SELECT tenant_id, name FROM ${sql.identifier(table)} ORDER BY name`),
      ),
    );

  it('each tenant sees only its own rows', async () => {
    await insert(TENANT_A, 'Asha');
    await insert(TENANT_B, 'Bruno');
    expect(await list(TENANT_A)).toEqual([{ tenant_id: TENANT_A, name: 'Asha' }]);
    expect(await list(TENANT_B)).toEqual([{ tenant_id: TENANT_B, name: 'Bruno' }]);
  });

  it('rejects writing a row for another tenant', async () => {
    await expect(
      runWithTenantContext(context(TENANT_A), () =>
        app.withTenantTransaction((tx) =>
          tx.execute(
            sql`INSERT INTO ${sql.identifier(table)} (tenant_id, name) VALUES (${TENANT_B}, ${'Mallory'})`,
          ),
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('cannot update or delete another tenant rows', async () => {
    const changed = await runWithTenantContext(context(TENANT_A), () =>
      app.withTenantTransaction((tx) =>
        tx.execute(
          sql`UPDATE ${sql.identifier(table)} SET name = ${'Hacked'} WHERE tenant_id = ${TENANT_B}`,
        ),
      ),
    );
    expect(changed).toBe(0);
    expect(await list(TENANT_B)).toEqual([{ tenant_id: TENANT_B, name: 'Bruno' }]);
  });

  it('returns nothing when no tenant is set', async () => {
    const rows = await app.withPlatformTransaction((tx) =>
      tx.many(employee, sql`SELECT tenant_id, name FROM ${sql.identifier(table)}`),
    );
    expect(rows).toEqual([]);
  });

  it('does not leak the tenant setting to the next transaction on the same connection', async () => {
    await list(TENANT_A);
    const after = await app.withPlatformTransaction((tx) =>
      tx.one(setting, sql`SELECT nullif(current_setting('app.tenant_id', true), '') AS value`),
    );
    expect(after.value).toBeNull();
  });

  it('requires a tenant context', async () => {
    await expect(app.withTenantTransaction(async () => 1)).rejects.toThrow(
      MissingTenantContextError,
    );
  });

  it('refuses a tenant from another cell', async () => {
    await expect(
      runWithTenantContext(context(TENANT_A, 'cell-other'), () =>
        app.withTenantTransaction(async () => 1),
      ),
    ).rejects.toThrow(CellMismatchError);
  });

  it('rolls back the whole transaction on error', async () => {
    await expect(
      runWithTenantContext(context(TENANT_A), () =>
        app.withTenantTransaction(async (tx) => {
          await tx.execute(
            sql`INSERT INTO ${sql.identifier(table)} (tenant_id, name) VALUES (${TENANT_A}, ${'Temp'})`,
          );
          throw new Error('boom');
        }),
      ),
    ).rejects.toThrow('boom');
    expect((await list(TENANT_A)).map((row) => row.name)).toEqual(['Asha']);
  });
});

describe('RLS audit', () => {
  it('flags a tenant table without row-level security', async () => {
    const bad = `it_unprotected_${suffix}`;
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      await owner.query(`CREATE TABLE ${bad} (tenant_id uuid NOT NULL)`);
      const violations = await findRowLevelSecurityViolations(ownerUrl);
      expect(violations.filter((v) => v.table.endsWith(bad)).map((v) => v.problem)).toEqual([
        'row level security is not enabled',
        'row level security is not forced',
        'no policies defined',
      ]);
    } finally {
      await owner.query(`DROP TABLE IF EXISTS ${bad}`);
      await owner.end();
    }
  });

  it('skips only tables explicitly marked as platform scope', async () => {
    const platform = `it_platform_${suffix}`;
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      await owner.query(`CREATE TABLE ${platform} (tenant_id uuid NOT NULL)`);
      await owner.query(
        `COMMENT ON TABLE ${platform} IS 'platform-scope: registry test, no tenant owns it'`,
      );
      const violations = await findRowLevelSecurityViolations(ownerUrl);
      expect(violations.filter((v) => v.table.endsWith(platform))).toEqual([]);
      await owner.query(`COMMENT ON TABLE ${platform} IS 'registry test'`);
      const unmarked = await findRowLevelSecurityViolations(ownerUrl);
      expect(unmarked.filter((v) => v.table.endsWith(platform))).toHaveLength(3);
    } finally {
      await owner.query(`DROP TABLE IF EXISTS ${platform}`);
      await owner.end();
    }
  });
});

describe('rollback', () => {
  it('rolls back the latest migration', async () => {
    expect(await migrator.down(1)).toEqual([1]);
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    const exists = await owner.query(`SELECT to_regclass($1) AS t`, [table]);
    await owner.end();
    expect(exists.rows[0]?.t).toBeNull();
  });
});
