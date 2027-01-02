/**
 * What Bloomonn's own operators may do in the console (ADR-0012). Unrelated to tenant permissions:
 * no tenant role can ever contain one of these.
 */
export const PLATFORM_PERMISSIONS = [
  'platform_tenant:read',
  'platform_tenant:manage',
  'platform_billing:manage',
  'platform_plan:manage',
] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export const OPERATOR_ROLES = ['admin', 'billing', 'support'] as const;
export type OperatorRole = (typeof OPERATOR_ROLES)[number];

export const OPERATOR_ROLE_PERMISSIONS: Record<OperatorRole, readonly PlatformPermission[]> = {
  admin: PLATFORM_PERMISSIONS,
  billing: ['platform_tenant:read', 'platform_billing:manage'],
  support: ['platform_tenant:read'],
};
