import { describe, expect, it } from 'vitest';
import { assertPermissionName } from '@bloomonn/authz';
import { covers, hasTenantGrant, mergeGrants, SYSTEM_ROLES } from './permissions.js';

describe('role grants', () => {
  it('keeps the widest scope per permission', () => {
    expect(
      mergeGrants([
        { permission: 'member:read', scope: 'self' },
        { permission: 'member:read', scope: 'tenant' },
        { permission: 'audit:read', scope: 'reports' },
      ]),
    ).toEqual([
      { permission: 'audit:read', scope: 'reports' },
      { permission: 'member:read', scope: 'tenant' },
    ]);
  });

  it('only covers grants held at the same or a wider scope', () => {
    const held = [{ permission: 'member:read', scope: 'reports' as const }];
    expect(covers(held, [{ permission: 'member:read', scope: 'self' }])).toBe(true);
    expect(covers(held, [{ permission: 'member:read', scope: 'tenant' }])).toBe(false);
    expect(covers(held, [{ permission: 'member:invite', scope: 'self' }])).toBe(false);
    expect(covers(held, [])).toBe(true);
  });

  it('recognises tenant-wide grants only', () => {
    expect(
      hasTenantGrant([{ permission: 'member:invite', scope: 'tenant' }], 'member:invite'),
    ).toBe(true);
    expect(hasTenantGrant([{ permission: 'member:invite', scope: 'self' }], 'member:invite')).toBe(
      false,
    );
  });

  it('defines valid system roles, with owner and admin privileged', () => {
    for (const role of SYSTEM_ROLES) {
      for (const grant of role.grants)
        expect(() => assertPermissionName(grant.permission)).not.toThrow();
    }
    const privileged = SYSTEM_ROLES.filter((r) => r.privileged).map((r) => r.key);
    expect(privileged).toEqual(['owner', 'admin']);
    const owner = SYSTEM_ROLES.find((r) => r.key === 'owner');
    const admin = SYSTEM_ROLES.find((r) => r.key === 'admin');
    expect(owner && admin && covers(owner.grants, admin.grants)).toBe(true);
  });
});
