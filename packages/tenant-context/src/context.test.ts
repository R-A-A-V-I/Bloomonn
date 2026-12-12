import { describe, expect, it } from 'vitest';
import {
  findTenantContext,
  getTenantContext,
  InvalidTenantContextError,
  MissingTenantContextError,
  runWithTenantContext,
} from './context.js';
import { tenantCacheKey, tenantRoom, tenantStorageKey } from './keys.js';

const A = '0b6c1f6e-5d1a-4c7e-9a43-6f1d2b9e7c11';
const B = '7e2d9c4a-1b3f-4e8d-8c5a-2f6b9d1e3a44';
const ctx = (tenantId: string) => ({
  tenantId,
  cellId: 'cell-1',
  actor: { type: 'user' as const, id: 'user-1' },
  correlationId: 'corr-12345678',
});

describe('tenant context', () => {
  it('throws when no context is set', () => {
    expect(() => getTenantContext()).toThrow(MissingTenantContextError);
    expect(findTenantContext()).toBeUndefined();
  });

  it('exposes the context inside the scope, including across awaits', async () => {
    await runWithTenantContext(ctx(A), async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(getTenantContext().tenantId).toBe(A);
    });
    expect(findTenantContext()).toBeUndefined();
  });

  it('keeps concurrent tenants apart', async () => {
    const seen = await Promise.all(
      [A, B].map((id) =>
        runWithTenantContext(ctx(id), async () => {
          await new Promise((resolve) => setTimeout(resolve, id === A ? 5 : 1));
          return getTenantContext().tenantId;
        }),
      ),
    );
    expect(seen).toEqual([A, B]);
  });

  it('refuses to switch tenant inside an existing context', () => {
    runWithTenantContext(ctx(A), () => {
      expect(() => runWithTenantContext(ctx(B), () => undefined)).toThrow(
        InvalidTenantContextError,
      );
    });
  });

  it('rejects invalid input', () => {
    expect(() => runWithTenantContext({ ...ctx('not-a-uuid') }, () => undefined)).toThrow(
      InvalidTenantContextError,
    );
    expect(() => runWithTenantContext({ ...ctx(A), cellId: 'Cell One' }, () => undefined)).toThrow(
      InvalidTenantContextError,
    );
  });

  it('returns a frozen context', () => {
    runWithTenantContext(ctx(A), () => {
      expect(Object.isFrozen(getTenantContext())).toBe(true);
      expect(Object.isFrozen(getTenantContext().actor)).toBe(true);
    });
  });
});

describe('tenant-scoped keys', () => {
  it('prefixes cache keys, storage keys and rooms with the tenant from context', () => {
    runWithTenantContext(ctx(A), () => {
      expect(tenantCacheKey('employee', '42')).toBe(`t:${A}:employee:42`);
      expect(tenantStorageKey('documents', 'payslip.pdf')).toBe(
        `tenants/${A}/documents/payslip.pdf`,
      );
      expect(tenantRoom('approvals')).toBe(`tenant:${A}:approvals`);
    });
  });

  it('rejects traversal and empty keys', () => {
    runWithTenantContext(ctx(A), () => {
      expect(() => tenantStorageKey('..', 'x')).toThrow();
      expect(() => tenantStorageKey('a..b')).toThrow();
      expect(() => tenantStorageKey('/etc/passwd')).toThrow();
      expect(() => tenantCacheKey('a:b')).toThrow();
      expect(() => tenantCacheKey()).toThrow();
    });
  });

  it('needs a tenant context', () => {
    expect(() => tenantCacheKey('x')).toThrow(MissingTenantContextError);
  });
});
