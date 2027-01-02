import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { GrpcUpstream } from '@bloomonn/grpc';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import {
  cancellationBody,
  changeBody,
  idParam,
  interval,
  pageQuery,
} from './billing.controllers.js';
import { tenantOrigin, type GatewayConfig } from './config.js';
import { OperatorSession, RequirePlatformPermission } from './decorators.js';
import { present, presentPage } from './present.js';
import { problem } from './problem.js';
import './state.js';
import type { TenantDirectory } from './tenants.js';
import {
  BILLING_UPSTREAM,
  CONTROL_PLANE_UPSTREAM,
  GATEWAY_CONFIG,
  TENANT_DIRECTORY,
} from './tokens.js';
import { parseInput } from './validation.js';

const text = (max: number) => z.string().max(max);
const amount = z.string().regex(/^\d{1,18}$/, 'A whole number of minor units, as text');
const tenantsQuery = pageQuery.extend({
  search: text(100).optional(),
  status: z
    .enum(['provisioning', 'active', 'suspended'])
    .transform((value) => `TENANT_STATUS_${value.toUpperCase()}`)
    .optional(),
});
const provisionBody = z.strictObject({
  slug: text(63),
  displayName: text(200),
  defaultDataRegion: text(50),
  ownerEmail: text(254),
  ownerName: text(100),
  country: text(2),
  planKey: text(63),
  currency: text(3),
  interval,
  seats: z.number().int().min(1).max(1_000_000),
  trialDays: z.number().int().min(0).max(90),
});
const reasonBody = z.strictObject({ reason: text(500) });
const planBody = z.strictObject({
  name: text(100),
  description: text(500).default(''),
  status: z.enum(['draft', 'active', 'retired']),
  minSeats: z.number().int().min(1).max(1_000_000),
  prices: z.array(z.strictObject({ currency: text(3), interval, unitAmountMinor: amount })).max(50),
  entitlementKeys: z.array(text(100)).max(100),
});
const overrideBody = z.strictObject({
  enabled: z.boolean(),
  reason: text(500),
  expiresAt: z.iso.datetime({ offset: true }).nullable().default(null),
});
const taxBody = z.strictObject({
  taxLabel: text(30),
  taxRateBp: z.number().int().min(0).max(10_000),
});
const paymentBody = z.strictObject({
  reference: text(100),
  amountMinor: amount,
  receivedAt: z.iso.datetime({ offset: true }),
});

/**
 * The operator console's API. The guard serves it on the console address only, to active operators
 * with the permission each route names. Work on one organisation runs in that organisation's context
 * with the operator as actor, so it lands in the organisation's own audit log.
 */
@Controller('v1/platform')
export class PlatformController {
  constructor(
    @Inject(CONTROL_PLANE_UPSTREAM) private readonly control: GrpcUpstream,
    @Inject(BILLING_UPSTREAM) private readonly billing: GrpcUpstream,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
  ) {}

  @Get('me')
  @OperatorSession()
  me(@Req() request: FastifyRequest) {
    const operator = request.gateway.operator;
    if (!operator?.user || !operator.session) {
      throw problem('UNAUTHENTICATED', 'Sign-in required');
    }
    return {
      user: operator.user,
      session: {
        expiresAt: operator.session.expiresAt,
        mfaSatisfied: operator.session.mfaSatisfied,
        amr: operator.session.amr,
      },
      role: operator.role,
      permissions: operator.permissions,
      stepUpRequired: operator.stepUpRequired,
    };
  }

  // --- organisations -----------------------------------------------------------------------------

  @Get('tenants')
  @RequirePlatformPermission('platform_tenant:read')
  async listTenants(@Req() request: FastifyRequest, @Query() query: unknown) {
    const input = parseInput(tenantsQuery, query);
    return presentPage(
      await this.control.unary('listTenants', input, {
        retries: 1,
        correlationId: request.gateway.correlationId,
      }),
    );
  }

  /** Reserves the address and returns; the steps run in the background. */
  @Post('tenants')
  @HttpCode(202)
  @RequirePlatformPermission('platform_tenant:manage')
  async provision(
    @Req() request: FastifyRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ) {
    if (!idempotencyKey) {
      throw problem('INVALID_ARGUMENT', 'Send an idempotency-key header', 'idempotency-key');
    }
    const input = parseInput(provisionBody, body);
    return present(
      await this.control.unary(
        'provisionTenant',
        { ...input, idempotencyKey, operatorId: this.operatorId(request) },
        { correlationId: request.gateway.correlationId },
      ),
    );
  }

  @Get('tenants/:tenantId')
  @RequirePlatformPermission('platform_tenant:read')
  async tenant(@Req() request: FastifyRequest, @Param('tenantId') id: string) {
    return this.inTenant(request, id, async (slug) => ({
      ...(present(await this.control.unary('getTenantDetail', {}, { retries: 1 })) as object),
      url: tenantOrigin(this.config, slug),
    }));
  }

  @Post('tenants/:tenantId/provisioning/retry')
  @HttpCode(202)
  @RequirePlatformPermission('platform_tenant:manage')
  retry(@Req() request: FastifyRequest, @Param('tenantId') id: string) {
    return this.inTenant(request, id, () => this.control.unary('retryProvisioning', {}));
  }

  @Post('tenants/:tenantId/owner-welcome')
  @HttpCode(202)
  @RequirePlatformPermission('platform_tenant:manage')
  resendWelcome(@Req() request: FastifyRequest, @Param('tenantId') id: string) {
    return this.inTenant(request, id, () =>
      this.control.unary('resendOwnerWelcome', {}, { deadlineMs: 20_000 }),
    );
  }

  @Post('tenants/:tenantId/suspension')
  @HttpCode(200)
  @RequirePlatformPermission('platform_tenant:manage')
  suspend(@Req() request: FastifyRequest, @Param('tenantId') id: string, @Body() body: unknown) {
    return this.setStatus(request, id, 'suspendTenant', body);
  }

  @Post('tenants/:tenantId/reactivation')
  @HttpCode(200)
  @RequirePlatformPermission('platform_tenant:manage')
  reactivate(@Req() request: FastifyRequest, @Param('tenantId') id: string, @Body() body: unknown) {
    return this.setStatus(request, id, 'reactivateTenant', body);
  }

  @Put('tenants/:tenantId/entitlement-overrides/:key')
  @RequirePlatformPermission('platform_billing:manage')
  setOverride(
    @Req() request: FastifyRequest,
    @Param('tenantId') id: string,
    @Param('key') entitlementKey: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(overrideBody, body);
    return this.inTenant(request, id, () =>
      this.control.unary('setEntitlementOverride', {
        override: { ...input, entitlementKey, expiresAt: input.expiresAt ?? '' },
      }),
    );
  }

  @Delete('tenants/:tenantId/entitlement-overrides/:key')
  @RequirePlatformPermission('platform_billing:manage')
  removeOverride(
    @Req() request: FastifyRequest,
    @Param('tenantId') id: string,
    @Param('key') entitlementKey: string,
  ) {
    return this.inTenant(request, id, () =>
      this.control.unary('removeEntitlementOverride', { entitlementKey }),
    );
  }

  // --- billing of one organisation ---------------------------------------------------------------

  @Get('tenants/:tenantId/billing')
  @RequirePlatformPermission('platform_tenant:read')
  billingOverview(@Req() request: FastifyRequest, @Param('tenantId') id: string) {
    return this.inTenant(request, id, async () =>
      present(await this.billing.unary('getBillingOverview', {}, { retries: 1 })),
    );
  }

  @Put('tenants/:tenantId/billing/tax')
  @RequirePlatformPermission('platform_billing:manage')
  setTax(@Req() request: FastifyRequest, @Param('tenantId') id: string, @Body() body: unknown) {
    const input = parseInput(taxBody, body);
    return this.inTenant(request, id, () => this.control.unary('setTenantTax', input));
  }

  @Post('tenants/:tenantId/billing/subscription/preview')
  @HttpCode(200)
  @RequirePlatformPermission('platform_billing:manage')
  previewChange(
    @Req() request: FastifyRequest,
    @Param('tenantId') id: string,
    @Body() body: unknown,
  ) {
    return this.changeSubscription(request, id, body, true);
  }

  @Put('tenants/:tenantId/billing/subscription')
  @RequirePlatformPermission('platform_billing:manage')
  change(@Req() request: FastifyRequest, @Param('tenantId') id: string, @Body() body: unknown) {
    return this.changeSubscription(request, id, body, false);
  }

  @Put('tenants/:tenantId/billing/subscription/cancellation')
  @RequirePlatformPermission('platform_billing:manage')
  cancellation(
    @Req() request: FastifyRequest,
    @Param('tenantId') id: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(cancellationBody, body);
    return this.inTenant(request, id, async () =>
      present(await this.billing.unary('setCancellation', input)),
    );
  }

  @Get('tenants/:tenantId/billing/invoices')
  @RequirePlatformPermission('platform_tenant:read')
  invoices(@Req() request: FastifyRequest, @Param('tenantId') id: string, @Query() query: unknown) {
    const input = parseInput(pageQuery, query);
    return this.inTenant(request, id, async () =>
      presentPage(await this.billing.unary('listInvoices', input, { retries: 1 })),
    );
  }

  @Get('tenants/:tenantId/billing/invoices/:invoiceId')
  @RequirePlatformPermission('platform_tenant:read')
  invoice(
    @Req() request: FastifyRequest,
    @Param('tenantId') id: string,
    @Param('invoiceId') invoice: string,
  ) {
    const invoiceId = parseInput(idParam, invoice);
    return this.inTenant(request, id, async () =>
      present(await this.billing.unary('getInvoice', { invoiceId }, { retries: 1 })),
    );
  }

  /** A bank transfer that has arrived. */
  @Post('tenants/:tenantId/billing/invoices/:invoiceId/payments')
  @HttpCode(201)
  @RequirePlatformPermission('platform_billing:manage')
  recordPayment(
    @Req() request: FastifyRequest,
    @Param('tenantId') id: string,
    @Param('invoiceId') invoice: string,
    @Body() body: unknown,
  ) {
    const input = { ...parseInput(paymentBody, body), invoiceId: parseInput(idParam, invoice) };
    return this.inTenant(request, id, async () =>
      present(await this.control.unary('recordPayment', input, { deadlineMs: 15_000 })),
    );
  }

  @Post('tenants/:tenantId/billing/invoices/:invoiceId/void')
  @HttpCode(200)
  @RequirePlatformPermission('platform_billing:manage')
  voidInvoice(
    @Req() request: FastifyRequest,
    @Param('tenantId') id: string,
    @Param('invoiceId') invoice: string,
    @Body() body: unknown,
  ) {
    const input = { ...parseInput(reasonBody, body), invoiceId: parseInput(idParam, invoice) };
    return this.inTenant(request, id, async () =>
      present(await this.control.unary('voidInvoice', input, { deadlineMs: 15_000 })),
    );
  }

  // --- plans -------------------------------------------------------------------------------------

  @Get('plans')
  @RequirePlatformPermission('platform_tenant:read')
  async plans(@Req() request: FastifyRequest) {
    const { correlationId } = request.gateway;
    return present(await this.control.unary('listPlans', {}, { retries: 1, correlationId }));
  }

  @Put('plans/:planKey')
  @RequirePlatformPermission('platform_plan:manage')
  async savePlan(
    @Req() request: FastifyRequest,
    @Param('planKey') planKey: string,
    @Body() body: unknown,
  ) {
    const plan = { ...parseInput(planBody, body), planKey };
    return present(
      await this.control.unary(
        'savePlan',
        { operatorId: this.operatorId(request), plan },
        { correlationId: request.gateway.correlationId },
      ),
    );
  }

  private operatorId(request: FastifyRequest): string {
    const userId = request.gateway.operator?.user?.userId;
    if (!userId) throw problem('UNAUTHENTICATED', 'Sign-in required');
    return userId;
  }

  private async inTenant<T>(
    request: FastifyRequest,
    id: string,
    run: (slug: string) => Promise<T>,
  ): Promise<T> {
    const tenantId = parseInput(idParam, id).toLowerCase();
    const { correlationId } = request.gateway;
    const tenant = await this.tenants.byId(tenantId, correlationId);
    if (!tenant || tenant.cellId !== this.config.CELL_ID) {
      throw problem('NOT_FOUND', 'Organisation not found');
    }
    return runWithTenantContext(
      {
        tenantId,
        cellId: tenant.cellId,
        actor: { type: 'user', id: `operator:${this.operatorId(request)}` },
        correlationId,
      },
      () => run(tenant.slug),
    );
  }

  private async setStatus(
    request: FastifyRequest,
    id: string,
    method: 'suspendTenant' | 'reactivateTenant',
    body: unknown,
  ) {
    const input = parseInput(reasonBody, body);
    const reply = await this.inTenant(request, id, () => this.control.unary(method, input));
    this.tenants.forget(id.toLowerCase());
    return present(reply);
  }

  private changeSubscription(request: FastifyRequest, id: string, body: unknown, preview: boolean) {
    const input = parseInput(changeBody, body);
    return this.inTenant(request, id, async () =>
      present(await this.billing.unary('changeSubscription', { ...input, preview })),
    );
  }
}
