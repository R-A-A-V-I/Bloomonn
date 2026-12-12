import { getTenantContext } from '@bloomonn/tenant-context';

/**
 * Deny-by-default authorization (Security.md).
 *
 * A permission is `<resource>:<action>`, for example `employee:read`. A grant gives a permission
 * at a scope:
 * - `tenant`  every record of that resource in the tenant
 * - `reports` records owned by people who report to the principal (direct or indirect)
 * - `self`    records owned by the principal
 * Field-level rules and maker/checker checks sit on top.
 */
export type Scope = 'self' | 'reports' | 'tenant';

const PERMISSION = /^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/;

export interface Grant {
  readonly permission: string;
  readonly scope: Scope;
}

export interface Principal {
  /** The person's ID within the tenant (employee or user ID used as record owner). */
  readonly subjectId: string;
  readonly tenantId: string;
  readonly grants: readonly Grant[];
  /** IDs of everyone who reports to this principal, directly or indirectly. */
  readonly reportIds?: ReadonlySet<string>;
}

export interface ResourceRef {
  readonly tenantId: string;
  /** Who the record belongs to (the employee it describes), when that matters. */
  readonly ownerId?: string;
}

export type Decision =
  | { readonly allowed: true; readonly scope: Scope }
  | { readonly allowed: false; readonly reason: DenyReason };

export type DenyReason = 'tenant_mismatch' | 'no_grant' | 'out_of_scope' | 'invalid_permission';

const SCOPE_RANK: Record<Scope, number> = { self: 0, reports: 1, tenant: 2 };

export function assertPermissionName(permission: string): void {
  if (!PERMISSION.test(permission)) {
    throw new Error(`Invalid permission name: ${permission}`);
  }
}

/**
 * Decides whether `principal` may perform `permission`, optionally on a specific record.
 * The principal, the record and the current tenant context must all be the same tenant.
 */
export function authorize(
  principal: Principal,
  permission: string,
  resource?: ResourceRef,
): Decision {
  if (!PERMISSION.test(permission)) return { allowed: false, reason: 'invalid_permission' };
  const { tenantId } = getTenantContext();
  if (principal.tenantId !== tenantId || (resource && resource.tenantId !== tenantId)) {
    return { allowed: false, reason: 'tenant_mismatch' };
  }
  const grants = principal.grants
    .filter((grant) => grant.permission === permission)
    .sort((a, b) => SCOPE_RANK[b.scope] - SCOPE_RANK[a.scope]);
  if (grants.length === 0) return { allowed: false, reason: 'no_grant' };
  if (!resource || resource.ownerId === undefined) {
    // No specific owner to check: any grant allows, and the caller must filter by scope.
    const broadest = grants[0];
    return broadest
      ? { allowed: true, scope: broadest.scope }
      : { allowed: false, reason: 'no_grant' };
  }
  for (const grant of grants) {
    if (grant.scope === 'tenant') return { allowed: true, scope: 'tenant' };
    if (grant.scope === 'reports' && principal.reportIds?.has(resource.ownerId)) {
      return { allowed: true, scope: 'reports' };
    }
    if (grant.scope === 'self' && resource.ownerId === principal.subjectId) {
      return { allowed: true, scope: 'self' };
    }
  }
  return { allowed: false, reason: 'out_of_scope' };
}

/**
 * Field-level policy: each listed field needs its own permission. Fields not listed are visible to
 * anyone allowed to read the record. Use for salary, bank details, national IDs, health data.
 */
export type FieldPolicy<T> = Partial<Record<keyof T & string, string>>;

/** Returns a copy of `record` without the fields the principal may not see. */
export function filterFields<T extends Record<string, unknown>>(
  principal: Principal,
  record: T,
  policy: FieldPolicy<T>,
  resource: ResourceRef,
): Partial<T> {
  const result: Partial<T> = {};
  for (const key of Object.keys(record) as (keyof T & string)[]) {
    const required = policy[key];
    if (required === undefined || authorize(principal, required, resource).allowed) {
      result[key] = record[key];
    }
  }
  return result;
}

/** Maker/checker: the person approving a sensitive change must not be the person who made it. */
export function isSeparateChecker(makerId: string, checkerId: string): boolean {
  return makerId.length > 0 && checkerId.length > 0 && makerId !== checkerId;
}
