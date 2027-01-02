import { z } from 'zod';
import { sql, type Database } from '@bloomonn/db';

export const tenantRowSchema = z.object({
  tenant_id: z.string().uuid(),
  slug: z.string(),
  display_name: z.string(),
  status: z.enum(['provisioning', 'active', 'suspended']),
  cell_id: z.string(),
  default_data_region: z.string(),
});

export type TenantRow = z.infer<typeof tenantRowSchema>;

const columns = sql`t.tenant_id, t.slug, t.display_name, t.status, t.cell_id, t.default_data_region`;

/**
 * Lookups for the gateway. Platform tables, so platform transactions (no tenant context). The
 * runtime role may add a tenant and change its status, never its address, cell or region.
 */
export class TenantRegistryRepository {
  constructor(private readonly db: Database) {}

  findById(tenantId: string): Promise<TenantRow | undefined> {
    return this.db.withPlatformTransaction((tx) =>
      tx.maybeOne(
        tenantRowSchema,
        sql`SELECT ${columns} FROM tenants t WHERE t.tenant_id = ${tenantId}`,
      ),
    );
  }

  /** Uses the unique index on `slug`. */
  findBySlug(slug: string): Promise<TenantRow | undefined> {
    return this.db.withPlatformTransaction((tx) =>
      tx.maybeOne(tenantRowSchema, sql`SELECT ${columns} FROM tenants t WHERE t.slug = ${slug}`),
    );
  }

  /** Uses the primary key on `tenant_domains.hostname`. Unverified domains never resolve. */
  findByVerifiedDomain(hostname: string): Promise<TenantRow | undefined> {
    return this.db.withPlatformTransaction((tx) =>
      tx.maybeOne(
        tenantRowSchema,
        sql`SELECT ${columns}
              FROM tenant_domains d
              JOIN tenants t ON t.tenant_id = d.tenant_id
             WHERE d.hostname = ${hostname}
               AND d.verified_at IS NOT NULL`,
      ),
    );
  }
}
