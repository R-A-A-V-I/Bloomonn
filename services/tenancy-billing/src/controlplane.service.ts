import { z } from 'zod';
import { AppError, createEvent, isBillingCurrency, isEntitlementKey } from '@bloomonn/contracts';
import { sql, type Database } from '@bloomonn/db';
import { addToOutbox } from '@bloomonn/messaging';
import { getTenantContext } from '@bloomonn/tenant-context';
import { billing, readAcrossTenants, type PlanRow } from './billing.repository.js';
import type { BillingService } from './billing.service.js';
import type { Position } from './paging.js';
import { operatorActor, type ProvisioningService } from './provisioning.js';
import { tenantRowSchema, type TenantRow } from './registry.repository.js';
import { Checks } from './validate.js';

const listRow = tenantRowSchema.extend({
  created_at: z.date(),
  position: z.string(),
  job_status: z.enum(['running', 'succeeded', 'failed']).nullable(),
  plan_name: z.string().nullable(),
  subscription_status: z.enum(['trialing', 'active', 'past_due', 'canceled']).nullable(),
  seats: z.number().int().nullable(),
  overdue_invoices: z.number().int(),
});
export type TenantListRow = z.infer<typeof listRow>;

const detailRow = tenantRowSchema.extend({
  created_at: z.date(),
  status_reason: z.string().nullable(),
});

const likeEscape = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** What Bloomonn's own operators do. The gateway has already checked who they are. */
export class ControlPlaneService {
  constructor(
    private readonly db: Database,
    private readonly billingService: BillingService,
    private readonly provisioning: ProvisioningService,
  ) {}

  /** Newest first, keyset on (created_at, tenant_id): uses tenants_created_idx. */
  listTenants(input: {
    limit: number;
    before: Position | undefined;
    search: string;
    status: TenantRow['status'] | undefined;
  }): Promise<TenantListRow[]> {
    const where = [sql`true`];
    if (input.before) {
      where.push(
        sql`(t.created_at, t.tenant_id) < (${input.before.at}::timestamptz, ${input.before.id}::uuid)`,
      );
    }
    if (input.status) where.push(sql`t.status = ${input.status}`);
    const search = input.search.trim().slice(0, 100);
    if (search) {
      const text = likeEscape(search);
      where.push(
        sql`(t.slug LIKE ${`${text.toLowerCase()}%`} OR t.display_name ILIKE ${`%${text}%`})`,
      );
    }
    return readAcrossTenants(this.db, (tx) =>
      tx.many(
        listRow,
        sql`SELECT t.tenant_id::text, t.slug, t.display_name, t.status, t.cell_id, t.default_data_region,
                   t.created_at, t.created_at::text AS position, j.status AS job_status, p.name AS plan_name,
                   s.status AS subscription_status, s.seats,
                   (SELECT count(*)::int FROM invoices i
                     WHERE i.tenant_id = t.tenant_id AND i.status = 'open' AND i.due_at < now()) AS overdue_invoices
              FROM tenants t
              LEFT JOIN provisioning_jobs j ON j.tenant_id = t.tenant_id
              LEFT JOIN subscriptions s ON s.tenant_id = t.tenant_id
              LEFT JOIN plans p ON p.plan_key = s.plan_key
             WHERE ${sql.join(where, sql` AND `)}
             ORDER BY t.created_at DESC, t.tenant_id DESC
             LIMIT ${input.limit}`,
      ),
    );
  }

  tenantDetail() {
    const { tenantId } = getTenantContext();
    return this.db.withTenantTransaction(async (tx) => {
      const tenant = await tx.maybeOne(
        detailRow,
        sql`SELECT tenant_id::text, slug, display_name, status, cell_id, default_data_region, created_at, status_reason
              FROM tenants WHERE tenant_id = ${tenantId}`,
      );
      if (!tenant) throw new AppError('NOT_FOUND', 'Organisation not found');
      return {
        tenant,
        job: await this.provisioning.job(tx, tenantId),
        overrides: await billing.overrides(tx),
      };
    });
  }

  suspend(reason: string): Promise<TenantRow> {
    return this.setStatus('active', 'suspended', reason);
  }

  reactivate(reason: string): Promise<TenantRow> {
    return this.setStatus('suspended', 'active', reason);
  }

  private async setStatus(
    from: 'active' | 'suspended',
    to: 'active' | 'suspended',
    reasonText: string,
  ): Promise<TenantRow> {
    const checks = new Checks();
    const reason = checks.text(reasonText, 'reason', 500, 3);
    checks.done();
    const { tenantId } = getTenantContext();
    return this.db.withTenantTransaction(async (tx) => {
      const tenant = await tx.maybeOne(
        tenantRowSchema,
        sql`UPDATE tenants SET status = ${to}, status_reason = ${reason}
             WHERE tenant_id = ${tenantId} AND status = ${from}
            RETURNING tenant_id::text, slug, display_name, status, cell_id, default_data_region`,
      );
      if (!tenant) {
        throw new AppError(
          'FAILED_PRECONDITION',
          to === 'suspended'
            ? 'Only an active organisation can be suspended'
            : 'Only a suspended organisation can be reactivated',
        );
      }
      if (to === 'active') await this.billingService.resume(tx);
      await addToOutbox(
        tx,
        createEvent({
          eventType: to === 'suspended' ? 'tenancy.tenant.suspended' : 'tenancy.tenant.reactivated',
          schemaVersion: 1,
          payload: { reason },
        }),
      );
      return tenant;
    });
  }

  listPlans(): Promise<PlanRow[]> {
    return this.db.withPlatformTransaction((tx) => billing.listPlans(tx));
  }

  /** Price changes reach new subscriptions only; module changes reach everyone on the plan. */
  async savePlan(input: PlanRow, operatorId: string, correlationId: string): Promise<PlanRow> {
    const checks = new Checks();
    checks.that(
      /^[a-z][a-z0-9_]{1,62}$/.test(input.plan_key),
      'planKey',
      'Use 2 to 63 lowercase letters, digits and underscores, starting with a letter',
    );
    const plan: PlanRow = {
      ...input,
      name: checks.text(input.name, 'name', 100),
      description: checks.text(input.description, 'description', 500, 0),
      entitlement_keys: [...new Set(input.entitlement_keys)].sort(),
    };
    checks.that(['draft', 'active', 'retired'].includes(plan.status), 'status', 'Unknown status');
    checks.that(
      Number.isInteger(plan.min_seats) && plan.min_seats >= 1 && plan.min_seats <= 1_000_000,
      'minSeats',
      'Choose at least 1 seat',
    );
    checks.that(
      plan.prices.every(
        (p) =>
          isBillingCurrency(p.currency) &&
          p.unit_amount_minor >= 0n &&
          p.unit_amount_minor <= 100_000_000_000n,
      ),
      'prices',
      'Use supported currencies and prices of zero or more',
    );
    checks.that(
      new Set(plan.prices.map((p) => `${p.currency}:${p.interval}`)).size === plan.prices.length,
      'prices',
      'Give each currency and interval one price',
    );
    checks.that(plan.entitlement_keys.every(isEntitlementKey), 'entitlementKeys', 'Unknown module');
    if (plan.status === 'active') {
      checks.that(plan.prices.length > 0, 'prices', 'An active plan needs a price');
      checks.that(
        plan.entitlement_keys.length > 0,
        'entitlementKeys',
        'Choose at least one module',
      );
    }
    checks.done();
    return this.db.withPlatformTransaction(async (tx) => {
      const before = await billing.findPlan(tx, plan.plan_key);
      await billing.savePlan(tx, plan);
      await tx.execute(sql`
        INSERT INTO platform_audit_log (actor, action, target, correlation_id, details)
        VALUES (${operatorActor(operatorId).id}, ${before ? 'plan.updated' : 'plan.created'}, ${plan.plan_key},
                ${correlationId}, ${JSON.stringify(
                  { before: before ?? null, after: plan },
                  (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value),
                )}::jsonb)`);
      const saved = await billing.findPlan(tx, plan.plan_key);
      if (!saved) throw new Error('plan missing after save');
      return saved;
    });
  }

  async setOverride(input: {
    key: string;
    enabled: boolean;
    reason: string;
    expiresAt: Date | null;
  }): Promise<void> {
    const checks = new Checks();
    checks.that(isEntitlementKey(input.key), 'entitlementKey', 'Unknown module');
    const reason = checks.text(input.reason, 'reason', 500, 3);
    checks.that(
      input.expiresAt === null || input.expiresAt > new Date(),
      'expiresAt',
      'Use a future date',
    );
    checks.done();
    const { actor } = getTenantContext();
    await this.db.withTenantTransaction(async (tx) => {
      await billing.setOverride(tx, { ...input, reason, by: actor.id });
      await addToOutbox(
        tx,
        createEvent({
          eventType: 'tenancy.entitlement.overridden',
          schemaVersion: 1,
          payload: {
            entitlementKey: input.key,
            enabled: input.enabled,
            reason,
            expiresAt: input.expiresAt?.toISOString() ?? null,
          },
        }),
      );
    });
  }

  async removeOverride(key: string): Promise<void> {
    await this.db.withTenantTransaction(async (tx) => {
      if ((await billing.removeOverride(tx, key)) === 0) {
        throw new AppError('NOT_FOUND', 'There is no exception for this module');
      }
      await addToOutbox(
        tx,
        createEvent({
          eventType: 'tenancy.entitlement.override_removed',
          schemaVersion: 1,
          payload: { entitlementKey: key },
        }),
      );
    });
  }
}
