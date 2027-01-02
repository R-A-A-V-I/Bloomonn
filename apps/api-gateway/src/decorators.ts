import { SetMetadata } from '@nestjs/common';
import type { EntitlementKey, PlatformPermission } from '@bloomonn/contracts';

export { Public, RequirePermission } from '@bloomonn/authz';

export const AUTHENTICATED_KEY = 'bloomonn:authenticated';
export const TENANT_OPTIONAL_KEY = 'bloomonn:tenant-optional';
export const PLATFORM_PERMISSION_KEY = 'bloomonn:platform-permission';
export const OPERATOR_KEY = 'bloomonn:operator';
export const FEATURE_KEY = 'bloomonn:feature';

/** Needs a signed-in member of the tenant, but no particular permission (for example /v1/me). */
export const Authenticated = () => SetMetadata(AUTHENTICATED_KEY, true);

/** Works without a tenant (platform host, no x-tenant-id): health checks, the tenant switcher. */
export const TenantOptional = () => SetMetadata(TENANT_OPTIONAL_KEY, true);

/** Console address only: an active Bloomonn operator with this permission and a second factor. */
export const RequirePlatformPermission = (permission: PlatformPermission) =>
  SetMetadata(PLATFORM_PERMISSION_KEY, permission);

/** Console address only: any active operator, also before the second factor. */
export const OperatorSession = () => SetMetadata(OPERATOR_KEY, true);

/** On top of the access rule: the organisation's plan must include this module. */
export const RequireFeature = (key: EntitlementKey) => SetMetadata(FEATURE_KEY, key);
