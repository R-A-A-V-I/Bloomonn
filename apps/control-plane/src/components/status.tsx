import { Badge } from '@bloomonn/ui';
import type { ProvisioningStatus, Tenant } from '@/lib/types';

export function TenantBadge({
  tenant,
  provisioning,
}: {
  tenant: Tenant;
  provisioning: ProvisioningStatus | null;
}) {
  if (tenant.status === 'suspended') return <Badge tone="warning">Suspended</Badge>;
  if (tenant.status === 'active') return <Badge tone="success">Active</Badge>;
  return provisioning === 'failed' ? (
    <Badge tone="danger">Set-up failed</Badge>
  ) : (
    <Badge tone="info">Setting up</Badge>
  );
}
