export { api, ApiError, safeNext } from '@bloomonn/web-kit/api';

export interface Grant {
  permission: string;
  scope: 'self' | 'reports' | 'tenant';
}

export interface Me {
  user: { userId: string; email: string; name: string };
  session: { expiresAt: string; mfaSatisfied: boolean; amr: string[] };
  tenant: { tenantId: string; slug: string; displayName: string };
  roleKeys: string[];
  grants: Grant[];
  stepUpRequired: boolean;
  /** Modules in the organisation's plan, for example module.people. */
  entitlements: string[];
}

export interface TenantSummary {
  tenantId: string;
  slug: string;
  displayName: string;
  url: string;
}

export interface AuditEvent {
  seq: number;
  eventId: string;
  eventType: string;
  occurredAt: string;
  recordedAt: string;
  actorType: string;
  actorId: string;
  correlationId: string;
  payload: Record<string, unknown>;
  hash: string;
}

export function can(me: Me | undefined, permission: string): boolean {
  return me?.grants.some((grant) => grant.permission === permission) ?? false;
}
