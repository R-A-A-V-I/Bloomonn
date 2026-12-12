/**
 * gRPC metadata keys that carry tenant context between services (ADR-0003).
 * The receiving service re-validates these against its own checks; they are never trusted alone.
 * Keys are product-neutral (ADR-0010).
 */
export const MetadataKeys = {
  tenantId: 'x-tenant-id',
  cellId: 'x-cell-id',
  actor: 'x-actor',
  correlationId: 'x-correlation-id',
} as const;

/** HTTP header the gateway accepts from API clients to pick a tenant (ADR-0006). */
export const TENANT_HEADER = 'x-tenant-id';
export const CORRELATION_HEADER = 'x-correlation-id';
