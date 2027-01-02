import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { AppError, createEvent, isDataRegion, toAppError } from '@bloomonn/contracts';
import { sql, type Database, type QueryExecutor } from '@bloomonn/db';
import { addToOutbox, isPermanentFailure } from '@bloomonn/messaging';
import type { Logger } from '@bloomonn/observability';
import { runWithTenantContext, type Actor } from '@bloomonn/tenant-context';
import { billing } from './billing.repository.js';
import type { BillingService } from './billing.service.js';
import { SERVICE_NAME, tenantOrigin, type TenancyConfig } from './config.js';
import { isValidSlug } from './hosts.js';
import type { IdentityProvisioning } from './identity-client.js';
import { tenantRowSchema, type TenantRow } from './registry.repository.js';
import { Checks } from './validate.js';

/** In order. Each is safe to repeat, and finished steps are never run again. */
export const PROVISIONING_STEPS = [
  'seed_access',
  'create_subscription',
  'verify',
  'activate',
  'welcome_owner',
] as const;
export type ProvisioningStepName = (typeof PROVISIONING_STEPS)[number];

export const MAX_ATTEMPTS = 5;
const LEASE_SECONDS = 120;
export const MAX_TRIAL_DAYS = 90;

const requestSchema = z.object({
  slug: z.string(),
  displayName: z.string(),
  region: z.string(),
  ownerEmail: z.string(),
  ownerName: z.string(),
  country: z.string(),
  planKey: z.string(),
  currency: z.string(),
  interval: z.enum(['month', 'year']),
  seats: z.number().int(),
  trialDays: z.number().int(),
});
export type ProvisioningRequest = z.infer<typeof requestSchema>;

const completedSchema = z.partialRecord(
  z.enum(PROVISIONING_STEPS),
  z.object({ at: z.string(), ownerUserId: z.string().optional() }),
);

export const jobRow = z.object({
  tenant_id: z.string(),
  request: requestSchema,
  requested_by: z.string(),
  correlation_id: z.string(),
  status: z.enum(['running', 'succeeded', 'failed']),
  completed_steps: completedSchema,
  attempts: z.number().int(),
  last_error: z.string().nullable(),
  created_at: z.date(),
});
export type JobRow = z.infer<typeof jobRow>;

const jobColumns = sql`j.tenant_id::text, j.request, j.requested_by, j.correlation_id, j.status, j.completed_steps,
  j.attempts, j.last_error, j.created_at`;
const tenantColumns = sql`tenant_id::text, slug, display_name, status, cell_id, default_data_region`;

/** Staff act in tenants under this ID, so a tenant's audit log shows it was Bloomonn. */
export const operatorActor = (operatorId: string): Actor => ({
  type: 'user',
  id: `operator:${operatorId}`,
});

/**
 * Sets up new organisations (Architecture.md, "Provision tenant"): reserve → seed roles and owner →
 * subscription → verify → activate → welcome the owner. The request only reserves; a worker does
 * the rest one step at a time and records each, so a crash or an outage resumes where it stopped.
 */
export class ProvisioningService {
  constructor(
    private readonly db: Database,
    private readonly billingService: BillingService,
    private readonly identity: IdentityProvisioning,
    private readonly config: TenancyConfig,
    private readonly logger: Logger,
  ) {}

  async reserve(
    input: ProvisioningRequest,
    options: { operatorId: string; idempotencyKey: string; correlationId: string },
  ): Promise<TenantRow> {
    const checks = new Checks();
    const slug = input.slug.trim().toLowerCase();
    checks.that(
      slug.length >= 2 && isValidSlug(slug),
      'slug',
      'Use 2 to 63 lowercase letters, digits and dashes; some names are reserved',
    );
    checks.that(isDataRegion(input.region), 'region', 'Choose a live data region');
    checks.that(
      Number.isInteger(input.trialDays) &&
        input.trialDays >= 0 &&
        input.trialDays <= MAX_TRIAL_DAYS,
      'trialDays',
      `Choose 0 to ${MAX_TRIAL_DAYS} days`,
    );
    const request: ProvisioningRequest = {
      ...input,
      slug,
      displayName: checks.text(input.displayName, 'displayName', 200),
      ownerEmail: checks.email(input.ownerEmail, 'ownerEmail'),
      ownerName: checks.text(input.ownerName, 'ownerName', 100),
      country: checks.country(input.country, 'country'),
    };
    checks.that(
      /^[A-Za-z0-9_-]{16,100}$/.test(options.idempotencyKey),
      'idempotencyKey',
      'Use 16 to 100 letters, digits, dashes or underscores',
    );
    checks.done();

    const reserved = await this.db.withPlatformTransaction(async (tx) => {
      // One request per key at a time, so a double click cannot reserve two addresses.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${options.idempotencyKey}, 0))`,
      );
      const earlier = await tx.maybeOne(
        jobRow,
        sql`SELECT ${jobColumns} FROM provisioning_jobs j WHERE j.idempotency_key = ${options.idempotencyKey}`,
      );
      if (earlier) {
        if (!isDeepStrictEqual(earlier.request, request)) {
          throw new AppError(
            'CONFLICT',
            'This request key was already used for another organisation',
          );
        }
        return { tenant: await this.tenant(tx, earlier.tenant_id), fresh: false };
      }
      await this.billingService.priceFor(tx, request);
      const tenant = await tx.maybeOne(
        tenantRowSchema,
        sql`INSERT INTO tenants (slug, display_name, status, cell_id, default_data_region)
            VALUES (${request.slug}, ${request.displayName}, 'provisioning', ${this.config.CELL_ID}, ${request.region})
            ON CONFLICT (slug) DO NOTHING
            RETURNING ${tenantColumns}`,
      );
      if (!tenant) {
        throw new AppError('ALREADY_EXISTS', 'That address is already taken', {
          fieldViolations: [{ field: 'slug', reason: 'taken', description: 'Already taken' }],
        });
      }
      await tx.execute(sql`
        INSERT INTO provisioning_jobs (tenant_id, idempotency_key, request, requested_by, correlation_id)
        VALUES (${tenant.tenant_id}, ${options.idempotencyKey}, ${JSON.stringify(request)}::jsonb,
                ${options.operatorId}, ${options.correlationId})`);
      return { tenant, fresh: true };
    });
    if (reserved.fresh) {
      this.logger.info({ tenantId: reserved.tenant.tenant_id }, 'organisation reserved');
    }
    return reserved.tenant;
  }

  /** Starts a failed job again from the step that failed. Must run in tenant context. */
  async retry(tenantId: string): Promise<void> {
    await this.db.withTenantTransaction(async (tx) => {
      const updated = await tx.execute(sql`
        UPDATE provisioning_jobs
           SET status = 'running', attempts = 0, next_attempt_at = now(), leased_until = NULL
         WHERE tenant_id = ${tenantId} AND status = 'failed'`);
      if (updated === 0) {
        throw new AppError('FAILED_PRECONDITION', 'There is no failed set-up to retry');
      }
      await addToOutbox(
        tx,
        createEvent({
          eventType: 'tenancy.tenant.provisioning_retried',
          schemaVersion: 1,
          payload: {},
        }),
      );
    });
  }

  job(tx: QueryExecutor, tenantId: string): Promise<JobRow | undefined> {
    return tx.maybeOne(
      jobRow,
      sql`SELECT ${jobColumns} FROM provisioning_jobs j WHERE j.tenant_id = ${tenantId}`,
    );
  }

  /** Sends the welcome email again. Must run in tenant context. */
  async resendWelcome(tenantId: string): Promise<void> {
    const { job, tenant } = await this.db.withTenantTransaction(async (tx) => ({
      job: await this.job(tx, tenantId),
      tenant: await this.tenant(tx, tenantId),
    }));
    const ownerUserId = job?.completed_steps.seed_access?.ownerUserId;
    if (!ownerUserId || tenant.status !== 'active') {
      throw new AppError('FAILED_PRECONDITION', 'This organisation is not ready for its owner yet');
    }
    await this.welcome(tenant, ownerUserId);
    await this.db.withTenantTransaction((tx) =>
      addToOutbox(
        tx,
        createEvent({
          eventType: 'tenancy.tenant.owner_welcomed',
          schemaVersion: 1,
          payload: { ownerUserId },
        }),
      ),
    );
  }

  /** Takes one due job and runs it as far as it goes. True when there was one. */
  async tick(): Promise<boolean> {
    const job = await this.db.withPlatformTransaction((tx) =>
      tx.maybeOne(
        jobRow,
        sql`UPDATE provisioning_jobs j
               SET leased_until = now() + make_interval(secs => ${LEASE_SECONDS})
             WHERE j.tenant_id = (
                     SELECT d.tenant_id FROM provisioning_jobs d JOIN tenants t ON t.tenant_id = d.tenant_id
                      WHERE d.status = 'running' AND d.next_attempt_at <= now()
                        AND (d.leased_until IS NULL OR d.leased_until < now())
                        AND t.cell_id = ${this.config.CELL_ID}
                      ORDER BY d.next_attempt_at
                      LIMIT 1
                        FOR UPDATE OF d SKIP LOCKED)
            RETURNING ${jobColumns}`,
      ),
    );
    if (!job) return false;
    const context = {
      tenantId: job.tenant_id,
      cellId: this.config.CELL_ID,
      actor: { type: 'service' as const, id: SERVICE_NAME },
      correlationId: job.correlation_id,
    };
    await runWithTenantContext(context, async () => {
      try {
        await this.run(job);
      } catch (error) {
        await this.recordFailure(job, error);
      }
    });
    return true;
  }

  private async run(job: JobRow): Promise<void> {
    const completed = { ...job.completed_steps };
    for (const step of PROVISIONING_STEPS) {
      if (completed[step]) continue;
      let ownerUserId: string | undefined;
      // Calls to identity happen outside any database transaction.
      if (step === 'seed_access') {
        ({ ownerUserId } = await this.identity.provisionAccess(
          job.request.ownerEmail,
          job.request.ownerName,
        ));
      }
      if (step === 'welcome_owner') {
        const tenant = await this.db.withPlatformTransaction((tx) =>
          this.tenant(tx, job.tenant_id),
        );
        await this.welcome(tenant, completed.seed_access?.ownerUserId ?? '');
      }
      await this.db.withTenantTransaction(async (tx) => {
        if (step === 'create_subscription') await this.createSubscription(tx, job);
        if (step === 'verify') await this.verify(tx, completed.seed_access?.ownerUserId);
        if (step === 'activate') await this.activate(tx, job);
        const done = { at: new Date().toISOString(), ...(ownerUserId ? { ownerUserId } : {}) };
        completed[step] = done;
        const last = step === PROVISIONING_STEPS.at(-1);
        await tx.execute(sql`
          UPDATE provisioning_jobs
             SET completed_steps = completed_steps || ${JSON.stringify({ [step]: done })}::jsonb,
                 attempts = 0, last_error = NULL,
                 leased_until = ${last ? null : new Date(Date.now() + LEASE_SECONDS * 1000)},
                 status = ${last ? 'succeeded' : 'running'},
                 completed_at = ${last ? new Date() : null}
           WHERE tenant_id = ${job.tenant_id}`);
      });
    }
  }

  private async createSubscription(tx: QueryExecutor, job: JobRow): Promise<void> {
    const { request } = job;
    const { unitAmount } = await this.billingService.priceFor(tx, request);
    await billing.createAccount(tx, {
      legalName: request.displayName,
      email: request.ownerEmail,
      country: request.country,
    });
    await this.billingService.createSubscription(tx, { ...request, unitAmount });
  }

  private async verify(tx: QueryExecutor, ownerUserId: string | undefined): Promise<void> {
    const [account, subscription, entitlements] = [
      await billing.account(tx),
      await billing.subscription(tx),
      await billing.entitlements(tx, new Date()),
    ];
    if (!ownerUserId || !account || !subscription || entitlements.length === 0) {
      throw new AppError('INTERNAL', 'The new organisation is incomplete');
    }
  }

  private async activate(tx: QueryExecutor, job: JobRow): Promise<void> {
    const changed = await tx.execute(sql`
      UPDATE tenants SET status = 'active' WHERE tenant_id = ${job.tenant_id} AND status = 'provisioning'`);
    if (changed === 0) return;
    await addToOutbox(
      tx,
      createEvent({
        eventType: 'tenancy.tenant.activated',
        schemaVersion: 1,
        payload: {
          slug: job.request.slug,
          requestedBy: operatorActor(job.requested_by).id,
          planKey: job.request.planKey,
        },
      }),
    );
  }

  private async recordFailure(job: JobRow, error: unknown): Promise<void> {
    const appError = toAppError(error);
    // Messages in the catalogue are safe to show; anything else keeps its detail in the log only.
    const summary = `${appError.code}: ${appError.code === 'INTERNAL' ? 'Something went wrong' : appError.message}`;
    const permanent = isPermanentFailure(error);
    const row = await this.db.withTenantTransaction(async (tx) => {
      const updated = await tx.one(
        z.object({ status: z.string(), attempts: z.number().int() }),
        sql`UPDATE provisioning_jobs
               SET attempts = attempts + 1, last_error = ${summary}, leased_until = NULL,
                   next_attempt_at = now() + make_interval(secs => least(300, (2 * power(3, attempts))::int)),
                   status = CASE WHEN ${permanent} OR attempts + 1 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'running' END
             WHERE tenant_id = ${job.tenant_id}
            RETURNING status, attempts`,
      );
      if (updated.status === 'failed') {
        await addToOutbox(
          tx,
          createEvent({
            eventType: 'tenancy.tenant.provisioning_failed',
            schemaVersion: 1,
            payload: { errorCode: appError.code },
          }),
        );
      }
      return updated;
    });
    this.logger[row.status === 'failed' ? 'error' : 'warn'](
      { err: error, tenantId: job.tenant_id, attempts: row.attempts },
      row.status === 'failed' ? 'provisioning failed' : 'provisioning step failed, will retry',
    );
  }

  private welcome(tenant: TenantRow, ownerUserId: string): Promise<void> {
    return this.identity.sendWelcome(
      ownerUserId,
      tenant.display_name,
      `${tenantOrigin(this.config, tenant.slug)}/`,
    );
  }

  private tenant(tx: QueryExecutor, tenantId: string): Promise<TenantRow> {
    return tx.one(
      tenantRowSchema,
      sql`SELECT ${tenantColumns} FROM tenants WHERE tenant_id = ${tenantId}`,
    );
  }
}
