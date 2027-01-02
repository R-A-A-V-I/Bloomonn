import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { GrpcUpstream } from '@bloomonn/grpc';
import { tenantOrigin, type GatewayConfig } from './config.js';
import { Public, RequirePermission, TenantOptional } from './decorators.js';
import { present, presentPage } from './present.js';
import { problem } from './problem.js';
import './state.js';
import { BILLING_UPSTREAM, GATEWAY_CONFIG } from './tokens.js';
import { parseInput } from './validation.js';

const text = (max: number) => z.string().max(max);
export const idParam = z.uuid();
export const pageQuery = z.strictObject({
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  pageToken: text(2048).optional(),
});
const accountBody = z.strictObject({
  legalName: text(200),
  billingEmail: text(254),
  addressLine1: text(200),
  addressLine2: text(200).default(''),
  city: text(100),
  region: text(100).default(''),
  postalCode: text(20).default(''),
  country: text(2),
  taxId: text(50).default(''),
});
export const interval = z
  .enum(['month', 'year'])
  .transform((value) => `BILLING_INTERVAL_${value.toUpperCase()}`);
export const changeBody = z.strictObject({
  planKey: text(63),
  interval,
  seats: z.number().int().min(1).max(1_000_000),
  version: z.number().int().min(0),
});
export const cancellationBody = z.strictObject({
  cancelAtPeriodEnd: z.boolean(),
  version: z.number().int().min(0),
});

/** Plan, invoices and payment for the organisation itself. */
@Controller('v1/billing')
export class BillingController {
  constructor(
    @Inject(BILLING_UPSTREAM) private readonly billing: GrpcUpstream,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
  ) {}

  @Get()
  @RequirePermission('billing:read')
  async overview() {
    return present(await this.billing.unary('getBillingOverview', {}, { retries: 1 }));
  }

  @Put('account')
  @RequirePermission('billing:manage')
  async updateAccount(@Body() body: unknown) {
    const account = parseInput(accountBody, body);
    return present(await this.billing.unary('updateBillingAccount', { account }));
  }

  /** What a change would cost, without making it. */
  @Post('subscription/preview')
  @HttpCode(200)
  @RequirePermission('billing:manage')
  async preview(@Body() body: unknown) {
    const input = parseInput(changeBody, body);
    return present(await this.billing.unary('changeSubscription', { ...input, preview: true }));
  }

  @Put('subscription')
  @RequirePermission('billing:manage')
  async change(@Body() body: unknown) {
    const input = parseInput(changeBody, body);
    return present(await this.billing.unary('changeSubscription', { ...input, preview: false }));
  }

  @Put('subscription/cancellation')
  @RequirePermission('billing:manage')
  async cancellation(@Body() body: unknown) {
    return present(await this.billing.unary('setCancellation', parseInput(cancellationBody, body)));
  }

  @Get('invoices')
  @RequirePermission('billing:read')
  async invoices(@Query() query: unknown) {
    const input = parseInput(pageQuery, query);
    return presentPage(await this.billing.unary('listInvoices', input, { retries: 1 }));
  }

  @Get('invoices/:invoiceId')
  @RequirePermission('billing:read')
  async invoice(@Param('invoiceId') id: string) {
    const invoiceId = parseInput(idParam, id);
    return present(await this.billing.unary('getInvoice', { invoiceId }, { retries: 1 }));
  }

  /** The return address is built here, never taken from the client. */
  @Post('invoices/:invoiceId/checkout')
  @HttpCode(200)
  @RequirePermission('billing:manage')
  checkout(@Req() request: FastifyRequest, @Param('invoiceId') id: string) {
    const invoiceId = parseInput(idParam, id);
    const tenant = request.gateway.tenant;
    if (!tenant) throw problem('INVALID_ARGUMENT', 'Choose an organisation', 'x-tenant-id');
    const returnUrl = `${tenantOrigin(this.config, tenant.slug)}/settings/billing/invoice?id=${invoiceId}`;
    return this.billing.unary('createCheckout', { invoiceId, returnUrl }, { deadlineMs: 15_000 });
  }
}

/**
 * Payment provider callbacks. Public because the provider has no session: the tenancy service
 * checks the signature over the exact bytes received, which is why the raw body is passed on.
 */
@Controller('v1/webhooks')
export class WebhooksController {
  constructor(@Inject(BILLING_UPSTREAM) private readonly billing: GrpcUpstream) {}

  @Post('stripe')
  @HttpCode(200)
  @Public()
  @TenantOptional()
  async stripe(@Req() request: RawBodyRequest<FastifyRequest>) {
    const signature = request.headers['stripe-signature'];
    if (!request.rawBody || typeof signature !== 'string') {
      throw problem('INVALID_ARGUMENT', 'Not a Stripe webhook');
    }
    await this.billing.unary(
      'handlePaymentWebhook',
      { provider: 'stripe', payload: request.rawBody, signature },
      { deadlineMs: 10_000, correlationId: request.gateway.correlationId },
    );
    return { received: true };
  }
}
