import { randomUUID } from 'node:crypto';
import { runWithTenantContext, type TenantContext } from '@bloomonn/tenant-context';

/**
 * Two-tenant harness for isolation tests (Plan-Phases: isolation tests are the Phase 1 exit gate).
 * Every tenant-scoped feature must prove that what tenant A writes, tenant B cannot read, change,
 * list, search, export or receive.
 */
export interface TenantPair {
  readonly a: TenantContext;
  readonly b: TenantContext;
  /** Runs `fn` as tenant A (or B). */
  asA<T>(fn: () => T): T;
  asB<T>(fn: () => T): T;
}

export function createTenantPair(options: { cellId?: string; actorId?: string } = {}): TenantPair {
  const make = (label: string): TenantContext => ({
    tenantId: randomUUID(),
    cellId: options.cellId ?? 'cell-test',
    actor: { type: 'user', id: options.actorId ?? `test-user-${label}` },
    correlationId: `test-${label}-${randomUUID()}`,
  });
  const a = make('a');
  const b = make('b');
  return {
    a,
    b,
    asA: (fn) => runWithTenantContext(a, fn),
    asB: (fn) => runWithTenantContext(b, fn),
  };
}

export interface IsolationProbe<T> {
  /** Creates a record as the current tenant and returns its ID. */
  create(): Promise<string>;
  /** Reads a record by ID as the current tenant. Must return undefined or throw NOT_FOUND for others. */
  read(id: string): Promise<T | undefined>;
  /** Lists records visible to the current tenant. */
  list(): Promise<readonly { id: string }[]>;
}

/**
 * Asserts the standard isolation contract for a repository or API:
 * B cannot read A's record by ID, and B's list never contains it. A can read its own record.
 * Returns a list of violations; an empty list means isolated.
 */
export async function findIsolationViolations<T>(
  pair: TenantPair,
  probe: IsolationProbe<T>,
): Promise<string[]> {
  const violations: string[] = [];
  const id = await pair.asA(() => probe.create());
  const ownRead = await pair.asA(() => probe.read(id));
  if (ownRead === undefined) violations.push('tenant A cannot read its own record');
  let crossRead: T | undefined;
  try {
    crossRead = await pair.asB(() => probe.read(id));
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== 'NOT_FOUND')
      violations.push(
        `tenant B read failed with ${code ?? 'an unexpected error'} instead of NOT_FOUND`,
      );
  }
  if (crossRead !== undefined) violations.push('tenant B can read tenant A record by ID');
  const listed = await pair.asB(() => probe.list());
  if (listed.some((item) => item.id === id))
    violations.push('tenant B list contains tenant A record');
  return violations;
}

/**
 * Synthetic people for fixtures. Names and contact details are obviously fake and never resemble
 * real employees (Skills.md: synthetic fixtures only).
 */
const GIVEN = ['Test', 'Sample', 'Demo', 'Fixture', 'Example', 'Mock'];
const FAMILY = ['Person', 'Employee', 'Worker', 'Member', 'User', 'Staff'];

export interface SyntheticPerson {
  id: string;
  givenName: string;
  familyName: string;
  workEmail: string;
  employeeNumber: string;
}

export function syntheticPeople(count: number, seed = 1): SyntheticPerson[] {
  return Array.from({ length: count }, (_, index) => {
    const n = index + seed;
    const givenName = `${GIVEN[n % GIVEN.length]}${n}`;
    const familyName = FAMILY[(n * 7) % FAMILY.length] ?? 'Person';
    return {
      id: randomUUID(),
      givenName,
      familyName,
      workEmail: `${givenName.toLowerCase()}.${familyName.toLowerCase()}@example.test`,
      employeeNumber: `TEST-${String(n).padStart(5, '0')}`,
    };
  });
}
