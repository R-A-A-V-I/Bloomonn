import { describe, expect, it } from 'vitest';
import { AppError } from '@bloomonn/contracts';
import { getTenantContext } from '@bloomonn/tenant-context';
import {
  createTenantPair,
  findIsolationViolations,
  syntheticPeople,
  type IsolationProbe,
} from './index.js';

function memoryRepository(leaky: boolean): IsolationProbe<{ id: string }> {
  const rows: { id: string; tenantId: string }[] = [];
  return {
    async create() {
      const id = `r-${rows.length + 1}`;
      rows.push({ id, tenantId: getTenantContext().tenantId });
      return id;
    },
    async read(id) {
      const row = rows.find(
        (r) => r.id === id && (leaky || r.tenantId === getTenantContext().tenantId),
      );
      if (!row) throw new AppError('NOT_FOUND', 'not found');
      return { id: row.id };
    },
    async list() {
      return rows.filter((r) => leaky || r.tenantId === getTenantContext().tenantId);
    },
  };
}

describe('two-tenant harness', () => {
  it('gives two distinct tenants in the same cell', () => {
    const pair = createTenantPair();
    expect(pair.a.tenantId).not.toBe(pair.b.tenantId);
    expect(pair.asA(() => getTenantContext().tenantId)).toBe(pair.a.tenantId);
    expect(pair.asB(() => getTenantContext().tenantId)).toBe(pair.b.tenantId);
  });

  it('passes an isolated repository', async () => {
    expect(await findIsolationViolations(createTenantPair(), memoryRepository(false))).toEqual([]);
  });

  it('catches a leaky repository', async () => {
    expect(await findIsolationViolations(createTenantPair(), memoryRepository(true))).toEqual([
      'tenant B can read tenant A record by ID',
      'tenant B list contains tenant A record',
    ]);
  });
});

describe('synthetic people', () => {
  it('are obviously fake and use a reserved test domain', () => {
    const people = syntheticPeople(5);
    expect(people).toHaveLength(5);
    for (const person of people) {
      expect(person.workEmail.endsWith('@example.test')).toBe(true);
      expect(person.employeeNumber).toMatch(/^TEST-\d{5}$/);
    }
  });
});
