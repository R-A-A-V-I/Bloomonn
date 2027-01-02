import type { Subscription } from '@bloomonn/web-kit';

export type TenantStatus = 'provisioning' | 'active' | 'suspended';
export type ProvisioningStatus = 'running' | 'succeeded' | 'failed';

export interface Tenant {
  tenantId: string;
  slug: string;
  displayName: string;
  status: TenantStatus;
  cellId: string;
  defaultDataRegion: string;
}

export interface TenantListItem {
  tenant: Tenant;
  createdAt: string;
  provisioningStatus: ProvisioningStatus | null;
  planName: string;
  subscriptionStatus: Subscription['status'] | null;
  seats: number;
  overdueInvoices: number;
}

export interface Provisioning {
  status: ProvisioningStatus;
  steps: { step: string; done: boolean; completedAt: string | null }[];
  attempts: number;
  lastError: string;
  ownerEmail: string;
  ownerName: string;
  createdAt: string;
}

export interface Override {
  entitlementKey: string;
  enabled: boolean;
  reason: string;
  expiresAt: string | null;
}

export interface TenantDetail {
  tenant: Tenant;
  url: string;
  createdAt: string;
  statusReason: string;
  provisioning: Provisioning | null;
  overrides: Override[];
}
