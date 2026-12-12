/** Needs the local stack: TEST_DB_OWNER_URL and TEST_DB_APP_URL. */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Database } from '@bloomonn/db';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { customFields, customFieldsMigration } from '../src/index.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const CELL = 'cell-test';
const A = randomUUID();
const B = randomUUID();
const ctx = (tenantId: string, actorId = 'hr-1') => ({
  tenantId,
  cellId: CELL,
  actor: { type: 'user' as const, id: actorId },
  correlationId: `corr-${randomUUID()}`,
});

let owner: pg.Client;
let db: Database;
const as = <T>(
  tenantId: string,
  fn: Parameters<Database['withTenantTransaction']>[0],
  actorId?: string,
) => runWithTenantContext(ctx(tenantId, actorId), () => db.withTenantTransaction(fn)) as Promise<T>;

beforeAll(async () => {
  owner = new pg.Client({ connectionString: required('TEST_DB_OWNER_URL') });
  await owner.connect();
  await owner.query(
    'DROP TABLE IF EXISTS custom_field_value_history; DROP TABLE IF EXISTS custom_field_values; DROP TABLE IF EXISTS custom_field_definitions;',
  );
  await owner.query(customFieldsMigration.up);
  db = new Database({
    connectionString: required('TEST_DB_APP_URL'),
    cellId: CELL,
    applicationName: 'cf-it',
  });
  await as(A, async (tx) => {
    await customFields.define(tx, {
      key: 'shirt_size',
      entityType: 'employee',
      type: 'select',
      label: { en: 'Shirt size', hi: 'शर्ट का साइज़' },
      options: [
        { value: 's', label: { en: 'S' } },
        { value: 'm', label: { en: 'M' } },
      ],
    });
    await customFields.define(tx, {
      key: 'nickname',
      entityType: 'employee',
      type: 'text',
      label: { en: 'Nickname' },
    });
  });
});

afterAll(async () => {
  await db.close();
  await owner.query(customFieldsMigration.down);
  await owner.end();
});

describe('custom fields', () => {
  const employee = randomUUID();

  it('saves values with optimistic concurrency and keeps every version', async () => {
    const first = await as<{ version: number }>(A, (tx) =>
      customFields.save(tx, 'employee', employee, { shirt_size: 's', nickname: 'Ash' }, 0),
    );
    expect(first.version).toBe(1);
    const second = await as<{ values: Record<string, unknown> }>(
      A,
      (tx) => customFields.save(tx, 'employee', employee, { shirt_size: 'm', nickname: null }, 1),
      'hr-2',
    );
    expect(second.values).toEqual({ shirt_size: 'm' });
    await expect(
      as(A, (tx) => customFields.save(tx, 'employee', employee, { shirt_size: 's' }, 1)),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const history = await as<{ version: number; changedBy: string }[]>(A, (tx) =>
      customFields.history(tx, 'employee', employee),
    );
    expect(history.map((entry) => [entry.version, entry.changedBy])).toEqual([
      [2, 'user:hr-2'],
      [1, 'user:hr-1'],
    ]);
  });

  it('rejects invalid and unknown values with field violations', async () => {
    const other = randomUUID();
    await expect(
      as(A, (tx) => customFields.save(tx, 'employee', other, { shirt_size: 'xxl' }, 0)),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
    await expect(
      as(A, (tx) => customFields.save(tx, 'employee', other, { salary_band: 'x' }, 0)),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  it('keeps archived values but refuses new writes to them', async () => {
    await as(A, (tx) => customFields.archive(tx, 'employee', 'shirt_size'));
    const stored = await as<{ values: Record<string, unknown>; version: number }>(A, (tx) =>
      customFields.save(tx, 'employee', employee, { nickname: 'Asha' }, 2),
    );
    expect(stored.values).toEqual({ shirt_size: 'm', nickname: 'Asha' });
    await expect(
      as(A, (tx) => customFields.save(tx, 'employee', employee, { shirt_size: 's' }, 3)),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  it('refuses to change a field type', async () => {
    await expect(
      as(A, (tx) =>
        customFields.define(tx, {
          key: 'nickname',
          entityType: 'employee',
          type: 'integer',
          label: { en: 'N' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'FAILED_PRECONDITION' });
  });

  it('isolates definitions and values between tenants', async () => {
    expect(await as<unknown[]>(B, (tx) => customFields.list(tx, 'employee'))).toEqual([]);
    expect(
      await as<{ version: number }>(B, (tx) => customFields.get(tx, 'employee', employee)),
    ).toEqual({ values: {}, version: 0 });
    expect(await as<unknown[]>(B, (tx) => customFields.history(tx, 'employee', employee))).toEqual(
      [],
    );
  });
});
