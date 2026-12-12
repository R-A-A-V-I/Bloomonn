import { getTenantContext } from './context.js';

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function assertSegments(kind: string, parts: readonly string[]): void {
  if (parts.length === 0) {
    throw new Error(`${kind} needs at least one segment`);
  }
  for (const part of parts) {
    if (!SEGMENT.test(part) || part.includes('..')) {
      throw new Error(`${kind} segment is not allowed: ${JSON.stringify(part)}`);
    }
  }
}

/**
 * Cache key namespaced by tenant, for Valkey. The tenant comes from context, never from a caller,
 * so one tenant cannot read another's cache entries.
 */
export function tenantCacheKey(...parts: string[]): string {
  assertSegments('cache key', parts);
  const { tenantId } = getTenantContext();
  return ['t', tenantId, ...parts].join(':');
}

/**
 * Object storage key namespaced by tenant. Rejects traversal, absolute paths and unusual characters.
 */
export function tenantStorageKey(...parts: string[]): string {
  assertSegments('storage key', parts);
  const { tenantId } = getTenantContext();
  return ['tenants', tenantId, ...parts].join('/');
}

/**
 * Socket.IO room name for the current tenant. Joining rooms must go through this helper.
 */
export function tenantRoom(...parts: string[]): string {
  assertSegments('room', parts);
  const { tenantId } = getTenantContext();
  return ['tenant', tenantId, ...parts].join(':');
}
