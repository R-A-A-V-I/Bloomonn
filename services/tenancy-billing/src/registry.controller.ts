import { Controller, Inject } from '@nestjs/common';
import { AppError } from '@bloomonn/contracts';
import {
  TenantRegistryServiceControllerMethods,
  TenantStatus,
  type GetTenantRequest,
  type GetTenantResponse,
  type ResolveTenantByHostRequest,
  type ResolveTenantByHostResponse,
  type Tenant,
  type TenantRegistryServiceController,
} from '@bloomonn/contracts/gen/platform/tenancy/v1/tenancy';
import { TENANCY_CONFIG, type TenancyConfig } from './config.js';
import { InvalidHostError, parseHost } from './hosts.js';
import { TenantRegistryRepository, type TenantRow } from './registry.repository.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const statusToProto: Record<TenantRow['status'], TenantStatus> = {
  provisioning: TenantStatus.TENANT_STATUS_PROVISIONING,
  active: TenantStatus.TENANT_STATUS_ACTIVE,
  suspended: TenantStatus.TENANT_STATUS_SUSPENDED,
};

/** Undefined for UNSPECIFIED, which means every status. */
export function tenantStatusFromProto(status: TenantStatus): TenantRow['status'] | undefined {
  const match = Object.entries(statusToProto).find(([, value]) => value === status);
  return match?.[0] as TenantRow['status'] | undefined;
}

export function toTenantMessage(row: TenantRow): Tenant {
  return {
    tenantId: row.tenant_id,
    slug: row.slug,
    displayName: row.display_name,
    status: statusToProto[row.status],
    cellId: row.cell_id,
    defaultDataRegion: row.default_data_region,
  };
}

/** Handler names that run before any tenant is known (see TenantContextInterceptor). */
export const CONTEXT_FREE_METHODS = ['resolveTenantByHost', 'getTenant'] as const;

/**
 * Tenant registry over gRPC. Returns tenants in every status; the gateway refuses requests for
 * tenants that are not active. Unknown hosts and tenants are NOT_FOUND.
 */
@Controller()
@TenantRegistryServiceControllerMethods()
export class TenantRegistryController implements TenantRegistryServiceController {
  constructor(
    @Inject(TenantRegistryRepository) private readonly registry: TenantRegistryRepository,
    @Inject(TENANCY_CONFIG) private readonly config: TenancyConfig,
  ) {}

  async resolveTenantByHost(
    request: ResolveTenantByHostRequest,
  ): Promise<ResolveTenantByHostResponse> {
    let parsed;
    try {
      parsed = parseHost(request.host, this.config.PLATFORM_BASE_DOMAIN);
    } catch (error) {
      if (error instanceof InvalidHostError) {
        throw new AppError('INVALID_ARGUMENT', 'Host is not a valid DNS name', {
          fieldViolations: [{ field: 'host', reason: 'INVALID_HOST', description: error.message }],
        });
      }
      throw error;
    }
    const row =
      parsed.kind === 'subdomain'
        ? await this.registry.findBySlug(parsed.slug)
        : parsed.kind === 'custom'
          ? await this.registry.findByVerifiedDomain(parsed.hostname)
          : undefined;
    if (!row) throw new AppError('NOT_FOUND', 'No tenant for this host');
    return { tenant: toTenantMessage(row) };
  }

  async getTenant(request: GetTenantRequest): Promise<GetTenantResponse> {
    if (!UUID.test(request.tenantId)) {
      throw new AppError('INVALID_ARGUMENT', 'tenant_id must be a UUID', {
        fieldViolations: [
          { field: 'tenant_id', reason: 'INVALID_UUID', description: 'tenant_id must be a UUID' },
        ],
      });
    }
    const row = await this.registry.findById(request.tenantId.toLowerCase());
    if (!row) throw new AppError('NOT_FOUND', 'Tenant not found');
    return { tenant: toTenantMessage(row) };
  }
}
