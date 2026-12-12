import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import {
  authorize,
  filterFields,
  isSeparateChecker,
  PermissionGuard,
  Public,
  RequirePermission,
  type Principal,
} from './index.js';

const A = '0b6c1f6e-5d1a-4c7e-9a43-6f1d2b9e7c11';
const B = '7e2d9c4a-1b3f-4e8d-8c5a-2f6b9d1e3a44';
const inTenant = <T>(tenantId: string, fn: () => T): T =>
  runWithTenantContext(
    {
      tenantId,
      cellId: 'cell-1',
      actor: { type: 'user', id: 'u' },
      correlationId: 'corr-12345678',
    },
    fn,
  );

const employee: Principal = {
  subjectId: 'emp-1',
  tenantId: A,
  grants: [
    { permission: 'employee:read', scope: 'self' },
    { permission: 'payslip:read', scope: 'self' },
  ],
};
const manager: Principal = {
  subjectId: 'mgr-1',
  tenantId: A,
  grants: [{ permission: 'employee:read', scope: 'reports' }],
  reportIds: new Set(['emp-1']),
};
const hrAdmin: Principal = {
  subjectId: 'hr-1',
  tenantId: A,
  grants: [
    { permission: 'employee:read', scope: 'tenant' },
    { permission: 'employee:read_compensation', scope: 'tenant' },
  ],
};

describe('authorize', () => {
  it('denies by default', () => {
    inTenant(A, () => {
      expect(authorize(employee, 'payroll:approve')).toEqual({
        allowed: false,
        reason: 'no_grant',
      });
    });
  });

  it('applies self, reports and tenant scopes', () => {
    inTenant(A, () => {
      const own = { tenantId: A, ownerId: 'emp-1' };
      const other = { tenantId: A, ownerId: 'emp-2' };
      expect(authorize(employee, 'employee:read', own).allowed).toBe(true);
      expect(authorize(employee, 'employee:read', other)).toEqual({
        allowed: false,
        reason: 'out_of_scope',
      });
      expect(authorize(manager, 'employee:read', own)).toEqual({ allowed: true, scope: 'reports' });
      expect(authorize(manager, 'employee:read', other).allowed).toBe(false);
      expect(authorize(hrAdmin, 'employee:read', other)).toEqual({
        allowed: true,
        scope: 'tenant',
      });
    });
  });

  it('denies across tenants even with a tenant-wide grant', () => {
    inTenant(B, () => {
      expect(authorize(hrAdmin, 'employee:read')).toEqual({
        allowed: false,
        reason: 'tenant_mismatch',
      });
    });
    inTenant(A, () => {
      expect(authorize(hrAdmin, 'employee:read', { tenantId: B, ownerId: 'x' }).allowed).toBe(
        false,
      );
    });
  });

  it('rejects malformed permission names', () => {
    inTenant(A, () => {
      expect(authorize(hrAdmin, 'EMPLOYEE READ')).toEqual({
        allowed: false,
        reason: 'invalid_permission',
      });
    });
  });
});

describe('filterFields', () => {
  it('strips fields the principal may not see', () => {
    inTenant(A, () => {
      const record = { id: 'emp-1', name: 'Asha', salaryMinor: 9_000_000 };
      const policy = { salaryMinor: 'employee:read_compensation' };
      const resource = { tenantId: A, ownerId: 'emp-1' };
      expect(filterFields(manager, record, policy, resource)).toEqual({
        id: 'emp-1',
        name: 'Asha',
      });
      expect(filterFields(hrAdmin, record, policy, resource)).toEqual(record);
    });
  });
});

describe('maker/checker', () => {
  it('requires two different people', () => {
    expect(isSeparateChecker('a', 'b')).toBe(true);
    expect(isSeparateChecker('a', 'a')).toBe(false);
    expect(isSeparateChecker('', 'b')).toBe(false);
  });
});

describe('PermissionGuard', () => {
  class Controller {
    read() {}
    health() {}
    forgotten() {}
  }
  const proto = Controller.prototype as unknown as Record<string, () => void>;
  const descriptor = (name: string) =>
    Object.getOwnPropertyDescriptor(proto, name) as PropertyDescriptor;
  RequirePermission('employee:read')(proto, 'read', descriptor('read'));
  Public()(proto, 'health', descriptor('health'));

  const contextFor = (handler: string): ExecutionContext =>
    ({
      getHandler: () => proto[handler],
      getClass: () => Controller,
    }) as unknown as ExecutionContext;

  it('allows public handlers without a principal', () => {
    const guard = new PermissionGuard(new Reflector(), () => undefined);
    expect(guard.canActivate(contextFor('health'))).toBe(true);
  });

  it('refuses handlers with no permission rule', () => {
    const guard = new PermissionGuard(new Reflector(), () => hrAdmin);
    inTenant(A, () =>
      expect(() => guard.canActivate(contextFor('forgotten'))).toThrow(ForbiddenException),
    );
  });

  it('requires a principal and a matching grant', () => {
    inTenant(A, () => {
      expect(() =>
        new PermissionGuard(new Reflector(), () => undefined).canActivate(contextFor('read')),
      ).toThrow(UnauthorizedException);
      expect(
        new PermissionGuard(new Reflector(), () => employee).canActivate(contextFor('read')),
      ).toBe(true);
      const noGrant: Principal = { subjectId: 'x', tenantId: A, grants: [] };
      expect(() =>
        new PermissionGuard(new Reflector(), () => noGrant).canActivate(contextFor('read')),
      ).toThrow(ForbiddenException);
    });
  });

  it('rejects invalid permission names at declaration time', () => {
    expect(() => RequirePermission('not valid')).toThrow();
  });
});
