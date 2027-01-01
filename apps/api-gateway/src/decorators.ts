import { SetMetadata } from '@nestjs/common';

export { Public, RequirePermission } from '@bloomonn/authz';

export const AUTHENTICATED_KEY = 'bloomonn:authenticated';
export const TENANT_OPTIONAL_KEY = 'bloomonn:tenant-optional';

/** Needs a signed-in member of the tenant, but no particular permission (for example /v1/me). */
export const Authenticated = () => SetMetadata(AUTHENTICATED_KEY, true);

/** Works without a tenant (platform host, no x-tenant-id): health checks, the tenant switcher. */
export const TenantOptional = () => SetMetadata(TENANT_OPTIONAL_KEY, true);
