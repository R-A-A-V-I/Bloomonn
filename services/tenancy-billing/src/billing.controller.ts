import { randomUUID } from 'node:crypto';
import type { Metadata } from '@grpc/grpc-js';
import { Controller, Inject } from '@nestjs/common';
import { AppError, CORRELATION_HEADER } from '@bloomonn/contracts';
import {
  BillingServiceControllerMethods,
  type BillingServiceController,
  type ChangeSubscriptionRequest,
  type ChangeSubscriptionResponse,
  type CreateCheckoutRequest,
  type CreateCheckoutResponse,
  type GetBillingOverviewResponse,
  type GetEntitlementsResponse,
  type GetInvoiceRequest,
  type GetInvoiceResponse,
  type HandlePaymentWebhookRequest,
  type HandlePaymentWebhookResponse,
  type ListInvoicesRequest,
  type ListInvoicesResponse,
  type SetCancellationRequest,
  type SetCancellationResponse,
  type UpdateBillingAccountRequest,
  type UpdateBillingAccountResponse,
} from '@bloomonn/contracts/gen/platform/billing/v1/billing';
import { BillingService } from './billing.service.js';
import { TENANCY_CONFIG, type TenancyConfig } from './config.js';
import {
  accountMessage,
  intervalFromProto,
  invalid,
  invoiceMessage,
  pageSize,
  planMessage,
  subscriptionMessage,
} from './messages.js';
import { decodePosition, encodePosition } from './paging.js';
import { requireUuid } from './validate.js';

const CORRELATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** The correlation ID of a call that arrives without tenant context. */
export function correlationFrom(metadata: Metadata | undefined): string {
  const value = metadata?.get(CORRELATION_HEADER)[0];
  return typeof value === 'string' && CORRELATION_ID.test(value) ? value : randomUUID();
}

@Controller()
@BillingServiceControllerMethods()
export class BillingController implements BillingServiceController {
  constructor(
    @Inject(BillingService) private readonly billing: BillingService,
    @Inject(TENANCY_CONFIG) private readonly config: TenancyConfig,
  ) {}

  async getBillingOverview(): Promise<GetBillingOverviewResponse> {
    const view = await this.billing.overview();
    return {
      account: view.account && accountMessage(view.account),
      subscription: view.subscription && subscriptionMessage(view.subscription),
      availablePlans: view.availablePlans.map(planMessage),
      entitlementKeys: view.entitlements,
      onlinePaymentsEnabled: this.billing.onlinePayments,
      transferInstructions: this.config.BILLING_TRANSFER_INSTRUCTIONS,
    };
  }

  async getEntitlements(): Promise<GetEntitlementsResponse> {
    return { entitlementKeys: await this.billing.entitlements() };
  }

  async updateBillingAccount(
    request: UpdateBillingAccountRequest,
  ): Promise<UpdateBillingAccountResponse> {
    const account = request.account;
    if (!account) throw invalid('account', 'Required');
    const saved = await this.billing.updateAccount({
      legal_name: account.legalName,
      billing_email: account.billingEmail,
      address_line1: account.addressLine1,
      address_line2: account.addressLine2,
      city: account.city,
      region: account.region,
      postal_code: account.postalCode,
      country: account.country,
      tax_id: account.taxId,
    });
    return { account: accountMessage(saved) };
  }

  async changeSubscription(
    request: ChangeSubscriptionRequest,
  ): Promise<ChangeSubscriptionResponse> {
    const result = await this.billing.changeSubscription({
      planKey: request.planKey,
      interval: intervalFromProto(request.interval),
      seats: request.seats,
      version: request.version,
      preview: request.preview,
    });
    return {
      subscription: subscriptionMessage(result.subscription),
      effective: result.effective,
      dueNowMinor: result.dueNow.toString(),
      renewalMinor: result.renewal.toString(),
      invoiceId: result.invoiceId,
    };
  }

  async setCancellation(request: SetCancellationRequest): Promise<SetCancellationResponse> {
    const saved = await this.billing.setCancellation(request.cancelAtPeriodEnd, request.version);
    return { subscription: subscriptionMessage(saved) };
  }

  async listInvoices(request: ListInvoicesRequest): Promise<ListInvoicesResponse> {
    const limit = pageSize(request.pageSize);
    const rows = await this.billing.listInvoices(limit + 1, decodePosition(request.pageToken));
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      invoices: page.map((row) => invoiceMessage(row)),
      nextPageToken:
        rows.length > limit && last
          ? encodePosition(last.issued_at.toISOString(), last.invoice_id)
          : '',
    };
  }

  async getInvoice(request: GetInvoiceRequest): Promise<GetInvoiceResponse> {
    const view = await this.billing.invoice(requireUuid(request.invoiceId, 'invoice_id'));
    return { invoice: invoiceMessage(view.invoice, view.lines, view.payments) };
  }

  async createCheckout(request: CreateCheckoutRequest): Promise<CreateCheckoutResponse> {
    const returnUrl = this.returnUrl(request.returnUrl);
    const invoiceId = requireUuid(request.invoiceId, 'invoice_id');
    return { url: await this.billing.createCheckout(invoiceId, returnUrl) };
  }

  async handlePaymentWebhook(
    request: HandlePaymentWebhookRequest,
    metadata?: Metadata,
  ): Promise<HandlePaymentWebhookResponse> {
    if (request.provider !== 'stripe') throw new AppError('NOT_FOUND', 'Unknown payment provider');
    await this.billing.handleWebhook(
      Buffer.from(request.payload),
      request.signature,
      correlationFrom(metadata),
    );
    return {};
  }

  /** Only our own addresses, so a payment page can never send people somewhere else. */
  private returnUrl(value: string): URL {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw invalid('return_url', 'Not a valid URL');
    }
    const ours = url.hostname.endsWith(`.${this.config.PLATFORM_BASE_DOMAIN}`);
    if (!ours || url.protocol !== `${this.config.PUBLIC_SCHEME}:` || url.username || url.password) {
      throw invalid('return_url', 'Must be an address of this platform');
    }
    return url;
  }
}
