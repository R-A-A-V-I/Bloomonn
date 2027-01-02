import { AppError } from '@bloomonn/contracts';
import type { GrpcUpstream } from '@bloomonn/grpc';

export interface TenantInfo {
  tenantId: string;
  slug: string;
  displayName: string;
  status: 'provisioning' | 'active' | 'suspended' | 'unknown';
  cellId: string;
}

interface TenantReply {
  tenant?: {
    tenantId: string;
    slug: string;
    displayName: string;
    status: string;
    cellId: string;
  };
}

const STATUS: Record<string, TenantInfo['status']> = {
  TENANT_STATUS_PROVISIONING: 'provisioning',
  TENANT_STATUS_ACTIVE: 'active',
  TENANT_STATUS_SUSPENDED: 'suspended',
};

const FOUND_MS = 30_000;
const MISSING_MS = 10_000;
const MAX_ENTRIES = 10_000;

/**
 * Tenant lookups from the registry, cached briefly (30 s found, 10 s not found) so each request
 * does not cost a registry call. Suspension therefore takes effect within 30 seconds, and at once on
 * the gateway instance that handled it. Tenants that are not active are looked up again sooner.
 */
export class TenantDirectory {
  private readonly cache = new Map<string, { tenant: TenantInfo | undefined; until: number }>();

  constructor(private readonly registry: GrpcUpstream) {}

  byHost(host: string, correlationId: string): Promise<TenantInfo | undefined> {
    return this.cached(`host:${host}`, () =>
      this.lookup('resolveTenantByHost', { host }, correlationId),
    );
  }

  byId(tenantId: string, correlationId: string): Promise<TenantInfo | undefined> {
    return this.cached(`id:${tenantId}`, () =>
      this.lookup('getTenant', { tenantId }, correlationId),
    );
  }

  /** Drops what is remembered about a tenant after its status changed. */
  forget(tenantId: string): void {
    for (const [key, entry] of this.cache) {
      if (entry.tenant?.tenantId === tenantId) this.cache.delete(key);
    }
  }

  private async cached(
    key: string,
    load: () => Promise<TenantInfo | undefined>,
  ): Promise<TenantInfo | undefined> {
    const hit = this.cache.get(key);
    if (hit && hit.until > Date.now()) return hit.tenant;
    const tenant = await load();
    if (this.cache.size >= MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.delete(key);
    this.cache.set(key, {
      tenant,
      until: Date.now() + (tenant?.status === 'active' ? FOUND_MS : MISSING_MS),
    });
    return tenant;
  }

  private async lookup(
    method: string,
    request: object,
    correlationId: string,
  ): Promise<TenantInfo | undefined> {
    try {
      const reply = await this.registry.unary<TenantReply>(method, request, {
        deadlineMs: 2_000,
        retries: 2,
        correlationId,
      });
      const tenant = reply.tenant;
      if (!tenant) return undefined;
      return {
        tenantId: tenant.tenantId,
        slug: tenant.slug,
        displayName: tenant.displayName,
        status: STATUS[tenant.status] ?? 'unknown',
        cellId: tenant.cellId,
      };
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === 'NOT_FOUND' || error.code === 'INVALID_ARGUMENT')
      ) {
        return undefined;
      }
      throw error;
    }
  }
}
