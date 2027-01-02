import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CORRELATION_HEADER, TENANT_HEADER } from '@bloomonn/contracts';
import type { Logger } from '@bloomonn/observability';
import type { GatewayConfig } from './config.js';
import { classifyHost, normaliseHost, rateLimitSubject } from './hosts.js';
import { problem, sendProblem } from './problem.js';
import type { RateDecision, RateLimiter } from './rate-limit.js';
import './state.js';
import type { TenantDirectory, TenantInfo } from './tenants.js';

const CORRELATION = /^[A-Za-z0-9._:-]{8,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MINUTE = 60_000;

export const AUTH_PREFIX = '/v1/auth';
/** SAML responses are cross-site form posts from the identity provider, signed by it. */
const CSRF_EXEMPT = [`${AUTH_PREFIX}/sso/saml2/`];
const HEALTH_PATHS = new Set(['/healthz', '/readyz']);

export interface EdgeDeps {
  config: GatewayConfig;
  tenants: TenantDirectory;
  limiter: RateLimiter;
  logger: Logger;
}

function pathOf(request: FastifyRequest): string {
  return request.url.split('?')[0] ?? '/';
}

function single(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? undefined : value;
}

function setRateHeaders(reply: FastifyReply, decision: RateDecision): void {
  reply.header('ratelimit-limit', decision.limit);
  reply.header('ratelimit-remaining', decision.remaining);
  reply.header('ratelimit-reset', decision.resetSeconds);
  if (!decision.allowed) reply.header('retry-after', decision.resetSeconds);
}

export async function enforceRateLimit(
  limiter: RateLimiter,
  reply: FastifyReply,
  bucket: string,
  subject: string,
  limit: number,
): Promise<void> {
  const decision = await limiter.hit(bucket, subject, limit, MINUTE);
  setRateHeaders(reply, decision);
  if (!decision.allowed) throw problem('RATE_LIMITED', 'Too many requests. Try again shortly.');
}

/**
 * Cross-site request forgery: a state-changing request from a browser must come from this very
 * origin. Browsers always send Origin on such requests (or at least Sec-Fetch-Site); a request with
 * neither is not from a browser, so it cannot carry a victim's cookies by accident.
 */
function checkSameOrigin(request: FastifyRequest, config: GatewayConfig, path: string): void {
  if (SAFE_METHODS.has(request.method)) return;
  if (CSRF_EXEMPT.some((prefix) => path.startsWith(prefix))) return;
  const origin = single(request, 'origin');
  const site = single(request, 'sec-fetch-site');
  if (origin !== undefined) {
    if (origin !== `${config.PUBLIC_SCHEME}://${request.host.toLowerCase()}`) {
      throw problem('PERMISSION_DENIED', 'Cross-site request refused');
    }
    return;
  }
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    throw problem('PERMISSION_DENIED', 'Cross-site request refused');
  }
}

async function resolveTenant(
  request: FastifyRequest,
  host: string,
  deps: EdgeDeps,
): Promise<TenantInfo | undefined> {
  const { config, tenants } = deps;
  const correlationId = request.gateway.correlationId;
  const header = single(request, TENANT_HEADER);
  if (request.headers[TENANT_HEADER] !== undefined && header === undefined) {
    throw problem('INVALID_ARGUMENT', 'Send x-tenant-id once', TENANT_HEADER);
  }
  if (header !== undefined && !UUID.test(header.toLowerCase())) {
    throw problem('INVALID_ARGUMENT', 'x-tenant-id must be a UUID', TENANT_HEADER);
  }
  const kind = classifyHost(host, config.PLATFORM_BASE_DOMAIN);
  if (kind.kind === 'console') {
    if (header !== undefined) {
      throw problem('INVALID_ARGUMENT', 'x-tenant-id is not used here', TENANT_HEADER);
    }
    request.gateway.console = true;
    return undefined;
  }
  let tenant: TenantInfo | undefined;
  if (kind.kind === 'tenant') {
    tenant = await tenants.byHost(kind.host, correlationId);
    if (!tenant) throw problem('NOT_FOUND', 'No organisation at this address');
    if (header !== undefined && header.toLowerCase() !== tenant.tenantId) {
      throw problem('INVALID_ARGUMENT', 'x-tenant-id does not match this address', TENANT_HEADER);
    }
  } else if (header !== undefined) {
    // Platform host: an API client picks the tenant. Membership is checked by identity later.
    tenant = await tenants.byId(header.toLowerCase(), correlationId);
    if (!tenant) throw problem('NOT_FOUND', 'Organisation not found');
  }
  if (!tenant) return undefined;
  if (tenant.cellId !== config.CELL_ID) {
    // Cross-cell routing happens at the edge from Phase 2; reaching this cell for it is a misroute.
    deps.logger.warn(
      { tenantId: tenant.tenantId, cellId: tenant.cellId },
      'tenant routed to wrong cell',
    );
    throw problem('NOT_FOUND', 'Organisation not found');
  }
  if (tenant.status !== 'active') {
    throw problem('FAILED_PRECONDITION', 'This organisation is not active');
  }
  return tenant;
}

/**
 * Runs before routing, for every request: correlation ID, security headers, host validation,
 * per-network rate limits, CSRF, and the tenant from the host or header.
 */
export function registerEdge(app: FastifyInstance, deps: EdgeDeps): void {
  const { config, limiter } = deps;
  app.decorateRequest('gateway', undefined as never);

  app.addHook('onRequest', async (request, reply) => {
    const incoming = single(request, CORRELATION_HEADER);
    const correlationId = incoming && CORRELATION.test(incoming) ? incoming : randomUUID();
    request.gateway = { correlationId };
    reply.header(CORRELATION_HEADER, correlationId);
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    reply.header('cross-origin-resource-policy', 'same-origin');
    if (config.PUBLIC_SCHEME === 'https') {
      reply.header('strict-transport-security', 'max-age=63072000; includeSubDomains');
    }

    const path = pathOf(request);
    if (HEALTH_PATHS.has(path)) return;
    try {
      // Subdomains of the base domain and custom domains alike; the registry decides which exist.
      const host = normaliseHost(request.host);
      if (!host) throw problem('NOT_FOUND', 'Unknown host');
      request.gateway.host = host;
      const network = rateLimitSubject(request.ip);
      await enforceRateLimit(limiter, reply, 'ip', network, config.RATE_LIMIT_IP_PER_MINUTE);
      if (path === AUTH_PREFIX || path.startsWith(`${AUTH_PREFIX}/`)) {
        await enforceRateLimit(limiter, reply, 'auth', network, config.RATE_LIMIT_AUTH_PER_MINUTE);
      }
      checkSameOrigin(request, config, path);
      const tenant = await resolveTenant(request, host, deps);
      if (tenant) request.gateway.tenant = tenant;
    } catch (error) {
      return sendProblem(reply, error, correlationId);
    }
  });
}
