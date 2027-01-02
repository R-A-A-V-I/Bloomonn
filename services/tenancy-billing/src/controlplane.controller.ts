import type { Metadata } from '@grpc/grpc-js';
import { Controller, Inject } from '@nestjs/common';
import { AppError } from '@bloomonn/contracts';
import { SubscriptionStatus } from '@bloomonn/contracts/gen/platform/billing/v1/billing';
import {
  ControlPlaneServiceControllerMethods,
  ProvisioningStatus,
  type ControlPlaneServiceController,
  type GetTenantDetailResponse,
  type ListPlansResponse,
  type ListTenantsRequest,
  type ListTenantsResponse,
  type Provisioning,
  type ProvisionTenantRequest,
  type ProvisionTenantResponse,
  type ReactivateTenantRequest,
  type ReactivateTenantResponse,
  type RecordPaymentRequest,
  type RecordPaymentResponse,
  type RemoveEntitlementOverrideRequest,
  type RemoveEntitlementOverrideResponse,
  type ResendOwnerWelcomeResponse,
  type RetryProvisioningResponse,
  type SavePlanRequest,
  type SavePlanResponse,
  type SetEntitlementOverrideRequest,
  type SetEntitlementOverrideResponse,
  type SetTenantTaxRequest,
  type SetTenantTaxResponse,
  type SuspendTenantRequest,
  type SuspendTenantResponse,
  type VoidInvoiceRequest,
  type VoidInvoiceResponse,
} from '@bloomonn/contracts/gen/platform/controlplane/v1/controlplane';
import { getTenantContext } from '@bloomonn/tenant-context';
import { correlationFrom } from './billing.controller.js';
import { BillingService } from './billing.service.js';
import { ControlPlaneService } from './controlplane.service.js';
import {
  accountMessage,
  amountFromProto,
  intervalFromProto,
  invalid,
  invoiceMessage,
  pageSize,
  planMessage,
  subscriptionStatusToProto,
} from './messages.js';
import { decodePosition, encodePosition } from './paging.js';
import { PROVISIONING_STEPS, ProvisioningService, type JobRow } from './provisioning.js';
import { tenantStatusFromProto, toTenantMessage } from './registry.controller.js';
import { requireUuid } from './validate.js';

/** Handler names that run without one tenant; they carry operator_id or are reads. */
export const CONTROL_PLANE_CONTEXT_FREE = [
  'listTenants',
  'provisionTenant',
  'listPlans',
  'savePlan',
] as const;

const jobStatusToProto: Record<JobRow['status'], ProvisioningStatus> = {
  running: ProvisioningStatus.PROVISIONING_STATUS_RUNNING,
  succeeded: ProvisioningStatus.PROVISIONING_STATUS_SUCCEEDED,
  failed: ProvisioningStatus.PROVISIONING_STATUS_FAILED,
};

function provisioningMessage(job: JobRow): Provisioning {
  return {
    status: jobStatusToProto[job.status],
    steps: PROVISIONING_STEPS.map((step) => ({
      step,
      done: job.completed_steps[step] !== undefined,
      completedAt: job.completed_steps[step]?.at ?? '',
    })),
    attempts: job.attempts,
    lastError: job.last_error ?? '',
    ownerEmail: job.request.ownerEmail,
    ownerName: job.request.ownerName,
    createdAt: job.created_at.toISOString(),
  };
}

function date(value: string, field: string): Date {
  const parsed = new Date(value);
  if (!value || Number.isNaN(parsed.getTime())) throw invalid(field, 'Use a valid date');
  return parsed;
}

/**
 * The gateway checks the operator and their permission. As a second line, tenant calls are refused
 * unless they come from an operator, so a tenant's own user can never reach them by a routing slip.
 */
function requireOperator(): string {
  const { actor, tenantId } = getTenantContext();
  if (actor.type !== 'user' || !actor.id.startsWith('operator:')) {
    throw new AppError('PERMISSION_DENIED', 'Only Bloomonn operators can do this');
  }
  return tenantId;
}

@Controller()
@ControlPlaneServiceControllerMethods()
export class ControlPlaneController implements ControlPlaneServiceController {
  constructor(
    @Inject(ControlPlaneService) private readonly controlPlane: ControlPlaneService,
    @Inject(ProvisioningService) private readonly provisioning: ProvisioningService,
    @Inject(BillingService) private readonly billing: BillingService,
  ) {}

  async listTenants(request: ListTenantsRequest): Promise<ListTenantsResponse> {
    const limit = pageSize(request.pageSize);
    const rows = await this.controlPlane.listTenants({
      limit: limit + 1,
      before: decodePosition(request.pageToken),
      search: request.search,
      status: tenantStatusFromProto(request.status),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      tenants: page.map((row) => ({
        tenant: toTenantMessage(row),
        createdAt: row.created_at.toISOString(),
        provisioningStatus: row.job_status
          ? jobStatusToProto[row.job_status]
          : ProvisioningStatus.PROVISIONING_STATUS_UNSPECIFIED,
        planName: row.plan_name ?? '',
        subscriptionStatus: row.subscription_status
          ? subscriptionStatusToProto[row.subscription_status]
          : SubscriptionStatus.SUBSCRIPTION_STATUS_UNSPECIFIED,
        seats: row.seats ?? 0,
        overdueInvoices: row.overdue_invoices,
      })),
      nextPageToken:
        rows.length > limit && last ? encodePosition(last.position, last.tenant_id) : '',
    };
  }

  async getTenantDetail(): Promise<GetTenantDetailResponse> {
    requireOperator();
    const view = await this.controlPlane.tenantDetail();
    return {
      tenant: toTenantMessage(view.tenant),
      createdAt: view.tenant.created_at.toISOString(),
      statusReason: view.tenant.status_reason ?? '',
      provisioning: view.job && provisioningMessage(view.job),
      overrides: view.overrides.map((row) => ({
        entitlementKey: row.entitlement_key,
        enabled: row.enabled,
        reason: row.reason,
        expiresAt: row.expires_at?.toISOString() ?? '',
      })),
    };
  }

  async provisionTenant(
    request: ProvisionTenantRequest,
    metadata?: Metadata,
  ): Promise<ProvisionTenantResponse> {
    const tenant = await this.provisioning.reserve(
      {
        slug: request.slug,
        displayName: request.displayName,
        region: request.defaultDataRegion,
        ownerEmail: request.ownerEmail,
        ownerName: request.ownerName,
        country: request.country,
        planKey: request.planKey,
        currency: request.currency,
        interval: intervalFromProto(request.interval),
        seats: request.seats,
        trialDays: request.trialDays,
      },
      {
        operatorId: requireUuid(request.operatorId, 'operator_id'),
        idempotencyKey: request.idempotencyKey,
        correlationId: correlationFrom(metadata),
      },
    );
    return { tenant: toTenantMessage(tenant) };
  }

  async retryProvisioning(): Promise<RetryProvisioningResponse> {
    await this.provisioning.retry(requireOperator());
    return {};
  }

  async resendOwnerWelcome(): Promise<ResendOwnerWelcomeResponse> {
    await this.provisioning.resendWelcome(requireOperator());
    return {};
  }

  async suspendTenant(request: SuspendTenantRequest): Promise<SuspendTenantResponse> {
    requireOperator();
    return { tenant: toTenantMessage(await this.controlPlane.suspend(request.reason)) };
  }

  async reactivateTenant(request: ReactivateTenantRequest): Promise<ReactivateTenantResponse> {
    requireOperator();
    return { tenant: toTenantMessage(await this.controlPlane.reactivate(request.reason)) };
  }

  async listPlans(): Promise<ListPlansResponse> {
    return { plans: (await this.controlPlane.listPlans()).map(planMessage) };
  }

  async savePlan(request: SavePlanRequest, metadata?: Metadata): Promise<SavePlanResponse> {
    const operatorId = requireUuid(request.operatorId, 'operator_id');
    const plan = request.plan;
    if (!plan) throw invalid('plan', 'Required');
    if (plan.status !== 'draft' && plan.status !== 'active' && plan.status !== 'retired') {
      throw invalid('status', 'Use draft, active or retired');
    }
    const saved = await this.controlPlane.savePlan(
      {
        plan_key: plan.planKey,
        name: plan.name,
        description: plan.description,
        status: plan.status,
        min_seats: plan.minSeats,
        prices: plan.prices.map((price) => ({
          currency: price.currency,
          interval: intervalFromProto(price.interval),
          unit_amount_minor: amountFromProto(price.unitAmountMinor, 'prices'),
        })),
        entitlement_keys: plan.entitlementKeys,
      },
      operatorId,
      correlationFrom(metadata),
    );
    return { plan: planMessage(saved) };
  }

  async setEntitlementOverride(
    request: SetEntitlementOverrideRequest,
  ): Promise<SetEntitlementOverrideResponse> {
    requireOperator();
    const override = request.override;
    if (!override) throw invalid('override', 'Required');
    await this.controlPlane.setOverride({
      key: override.entitlementKey,
      enabled: override.enabled,
      reason: override.reason,
      expiresAt: override.expiresAt ? date(override.expiresAt, 'expiresAt') : null,
    });
    return {};
  }

  async removeEntitlementOverride(
    request: RemoveEntitlementOverrideRequest,
  ): Promise<RemoveEntitlementOverrideResponse> {
    requireOperator();
    await this.controlPlane.removeOverride(request.entitlementKey);
    return {};
  }

  async setTenantTax(request: SetTenantTaxRequest): Promise<SetTenantTaxResponse> {
    requireOperator();
    return {
      account: accountMessage(await this.billing.setTax(request.taxLabel, request.taxRateBp)),
    };
  }

  async recordPayment(request: RecordPaymentRequest): Promise<RecordPaymentResponse> {
    requireOperator();
    const view = await this.billing.recordPayment({
      invoiceId: requireUuid(request.invoiceId, 'invoice_id'),
      reference: request.reference,
      amountMinor: amountFromProto(request.amountMinor, 'amountMinor'),
      receivedAt: date(request.receivedAt, 'receivedAt'),
    });
    return { invoice: invoiceMessage(view.invoice, view.lines, view.payments) };
  }

  async voidInvoice(request: VoidInvoiceRequest): Promise<VoidInvoiceResponse> {
    requireOperator();
    const view = await this.billing.voidInvoice(
      requireUuid(request.invoiceId, 'invoice_id'),
      request.reason,
    );
    return { invoice: invoiceMessage(view.invoice, view.lines, view.payments) };
  }
}
