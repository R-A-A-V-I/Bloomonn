import { Metadata } from '@grpc/grpc-js';
import { MetadataKeys } from '@bloomonn/contracts';
import { getTenantContext, parseTenantContext, type TenantContext } from '@bloomonn/tenant-context';

/** Builds outgoing metadata from the current tenant context. */
export function contextToMetadata(metadata: Metadata = new Metadata()): Metadata {
  const context = getTenantContext();
  metadata.set(MetadataKeys.tenantId, context.tenantId);
  metadata.set(MetadataKeys.cellId, context.cellId);
  metadata.set(MetadataKeys.actor, `${context.actor.type}:${context.actor.id}`);
  metadata.set(MetadataKeys.correlationId, context.correlationId);
  return metadata;
}

function single(metadata: Metadata, key: string): string | undefined {
  const values = metadata.get(key);
  if (values.length !== 1) return undefined;
  const [value] = values;
  return typeof value === 'string' ? value : undefined;
}

/**
 * Reads and validates tenant context from incoming metadata. Duplicate or missing keys are refused.
 * Throws InvalidTenantContextError on anything malformed.
 */
export function metadataToContext(metadata: Metadata): TenantContext {
  const actor = single(metadata, MetadataKeys.actor) ?? '';
  const separator = actor.indexOf(':');
  return parseTenantContext({
    tenantId: single(metadata, MetadataKeys.tenantId),
    cellId: single(metadata, MetadataKeys.cellId),
    actor: {
      type: separator > 0 ? actor.slice(0, separator) : undefined,
      id: separator > 0 ? actor.slice(separator + 1) : undefined,
    },
    correlationId: single(metadata, MetadataKeys.correlationId),
  });
}
