import { getTenantContext } from '@bloomonn/tenant-context';
import type { GrpcUpstream } from '@bloomonn/grpc';

const KEEP_MS = 30_000;
const MAX_ENTRIES = 10_000;

/** Modules the tenant in context may use, from the tenancy and billing service. */
export class Entitlements {
  private readonly cache = new Map<string, { keys: string[]; until: number }>();

  constructor(private readonly billing: Pick<GrpcUpstream, 'unary'>) {}

  async current(): Promise<string[]> {
    const reply = await this.billing.unary<{ entitlementKeys: string[] }>(
      'getEntitlements',
      {},
      { retries: 1 },
    );
    return reply.entitlementKeys;
  }

  /** At most 30 seconds old, for the check on every module request. */
  async recent(): Promise<string[]> {
    const { tenantId } = getTenantContext();
    const hit = this.cache.get(tenantId);
    if (hit && hit.until > Date.now()) return hit.keys;
    const keys = await this.current();
    if (this.cache.size >= MAX_ENTRIES) this.cache.clear();
    this.cache.set(tenantId, { keys, until: Date.now() + KEEP_MS });
    return keys;
  }
}
