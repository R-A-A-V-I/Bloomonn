import { isIP } from 'node:net';
import { z } from 'zod';
import { defineEdgeEnv } from '@bloomonn/service-kit';

const dnsName = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const hostPort = /^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):\d{1,5}$/;
const perMinute = (fallback: number) =>
  z.coerce.number().int().min(1).max(1_000_000).default(fallback);

/** An IP address or CIDR block, for the trusted proxy list. */
const ipOrCidr = z.string().refine((value) => {
  const [address, bits, extra] = value.split('/');
  if (!address || extra !== undefined) return false;
  const family = isIP(address);
  if (family === 0) return false;
  if (bits === undefined) return true;
  const n = Number(bits);
  return Number.isInteger(n) && n >= 0 && n <= (family === 4 ? 32 : 128);
}, 'an IP address or CIDR block');

export const gatewayEnvSchema = defineEdgeEnv({
  HTTP_BIND_ADDRESS: z.string().regex(hostPort, 'host:port').default('127.0.0.1:8080'),
  /** Tenants live at `<slug>.<PLATFORM_BASE_DOMAIN>`; the bare domain is the platform host. */
  PLATFORM_BASE_DOMAIN: z.string().toLowerCase().regex(dnsName, 'a DNS name'),
  /** Scheme browsers use to reach the gateway (TLS ends at Cloudflare and the load balancer). */
  PUBLIC_SCHEME: z.enum(['https', 'http']).default('https'),
  /** Port in links the gateway builds, for local development (the web app on :3000). */
  PUBLIC_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  /**
   * Proxies whose X-Forwarded-For and X-Forwarded-Host are believed: the load balancer and the
   * Cloudflare ranges in production. Comma-separated IPs or CIDR blocks.
   */
  TRUSTED_PROXIES: z
    .string()
    .default('127.0.0.1,::1')
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    )
    .pipe(z.array(ipOrCidr)),
  TENANCY_GRPC_ADDRESS: z.string().regex(hostPort, 'host:port'),
  IDENTITY_GRPC_ADDRESS: z.string().regex(hostPort, 'host:port'),
  /** Identity's Better Auth HTTP API, on a private address. */
  IDENTITY_AUTH_HTTP_URL: z.url({ protocol: /^https?$/ }),
  AUDIT_GRPC_ADDRESS: z.string().regex(hostPort, 'host:port'),
  /** Shared rate-limit counters, for example redis://127.0.0.1:6379/0 or rediss:// with TLS. */
  VALKEY_URL: z.url({ protocol: /^rediss?$/ }),
  RATE_LIMIT_IP_PER_MINUTE: perMinute(300),
  RATE_LIMIT_AUTH_PER_MINUTE: perMinute(60),
  RATE_LIMIT_TENANT_PER_MINUTE: perMinute(3000),
  MAX_BODY_BYTES: z.coerce.number().int().min(1024).max(1_048_576).default(65_536),
});

export type GatewayConfig = z.infer<typeof gatewayEnvSchema>;

export function assertGatewayConfig(config: GatewayConfig): void {
  if (config.NODE_ENV === 'production' && config.PUBLIC_SCHEME !== 'https') {
    throw new Error('PUBLIC_SCHEME must be https in production');
  }
  if (config.NODE_ENV === 'production' && config.PUBLIC_PORT !== undefined) {
    throw new Error('PUBLIC_PORT is for local development only');
  }
}

/** The address people use for an organisation, built from configuration, never from the request. */
export function tenantOrigin(config: GatewayConfig, slug: string): string {
  const port = config.PUBLIC_PORT === undefined ? '' : `:${config.PUBLIC_PORT}`;
  return `${config.PUBLIC_SCHEME}://${slug}.${config.PLATFORM_BASE_DOMAIN}${port}`;
}

export const SERVICE_NAME = 'api-gateway';
export const SERVICE_VERSION = '0.1.0';
