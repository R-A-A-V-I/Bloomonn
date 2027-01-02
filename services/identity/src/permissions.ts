import type { Grant, Scope } from '@bloomonn/authz';

/** Permissions owned by the identity service. Other services add their own catalogues. */
export const IDENTITY_PERMISSIONS = [
  'member:read',
  'member:invite',
  'member:manage',
  'role:read',
  'role:manage',
  'audit:read',
  'tenant:manage',
] as const;

/** Owned by the tenancy and billing service; only the owner role has them by default. */
export const BILLING_PERMISSIONS = ['billing:read', 'billing:manage'] as const;

export interface SystemRole {
  key: string;
  name: string;
  privileged: boolean;
  grants: readonly Grant[];
}

const tenantWide = (permissions: readonly string[]): Grant[] =>
  permissions.map((permission) => ({ permission, scope: 'tenant' as const }));

/** Roles every tenant starts with. Owner and admin are privileged: they need MFA to take effect. */
export const SYSTEM_ROLES: readonly SystemRole[] = [
  {
    key: 'owner',
    name: 'Owner',
    privileged: true,
    grants: tenantWide([...IDENTITY_PERMISSIONS, ...BILLING_PERMISSIONS]),
  },
  {
    key: 'admin',
    name: 'Administrator',
    privileged: true,
    grants: tenantWide([
      'member:read',
      'member:invite',
      'member:manage',
      'role:read',
      'audit:read',
    ]),
  },
  {
    key: 'employee',
    name: 'Employee',
    privileged: false,
    grants: [{ permission: 'member:read', scope: 'self' }],
  },
];

const RANK: Record<Scope, number> = { self: 0, reports: 1, tenant: 2 };

/** Merges grants, keeping the widest scope per permission. */
export function mergeGrants(grants: readonly Grant[]): Grant[] {
  const widest = new Map<string, Scope>();
  for (const grant of grants) {
    const current = widest.get(grant.permission);
    if (!current || RANK[grant.scope] > RANK[current]) widest.set(grant.permission, grant.scope);
  }
  return [...widest]
    .map(([permission, scope]) => ({ permission, scope }))
    .sort((a, b) => a.permission.localeCompare(b.permission));
}

/**
 * True when `held` covers every grant in `wanted` at the same or a wider scope. Used to stop people
 * from handing out access they do not have themselves.
 */
export function covers(held: readonly Grant[], wanted: readonly Grant[]): boolean {
  const merged = new Map(mergeGrants(held).map((g) => [g.permission, g.scope]));
  return wanted.every((grant) => {
    const scope = merged.get(grant.permission);
    return scope !== undefined && RANK[scope] >= RANK[grant.scope];
  });
}

export function hasTenantGrant(grants: readonly Grant[], permission: string): boolean {
  return grants.some((g) => g.permission === permission && g.scope === 'tenant');
}
