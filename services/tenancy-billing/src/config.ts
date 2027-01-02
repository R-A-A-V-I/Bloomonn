import { z } from 'zod';
import { emailEnvShape } from '@bloomonn/email';
import { defineServiceEnv, kafkaEnvShape } from '@bloomonn/service-kit';

const hostPort = /^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):\d{1,5}$/;

export const tenancyEnvSchema = defineServiceEnv({
  ...kafkaEnvShape,
  ...emailEnvShape,
  /** Tenants live at `<slug>.<PLATFORM_BASE_DOMAIN>`, for example `bloomonn.com`. */
  PLATFORM_BASE_DOMAIN: z
    .string()
    .toLowerCase()
    .regex(/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, 'a DNS name'),
  /** Scheme and port of organisation addresses in emails. Production is https with no port. */
  PUBLIC_SCHEME: z.enum(['https', 'http']).default('https'),
  PUBLIC_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  /** Identity service, called by provisioning to create the owner's access. */
  IDENTITY_GRPC_ADDRESS: z.string().regex(hostPort, 'host:port'),
  /** Who issues the invoices: registered name, address (one line) and tax number. */
  BILLING_ISSUER_NAME: z.string().min(1).max(200),
  BILLING_ISSUER_ADDRESS: z.string().min(1).max(500),
  BILLING_ISSUER_TAX_ID: z.string().max(50).default(''),
  /** How to pay by bank transfer, shown with every open invoice. */
  BILLING_TRANSFER_INSTRUCTIONS: z.string().max(500).default(''),
  /** Invoice numbers are `<prefix>-<year>-<number>`. */
  BILLING_INVOICE_PREFIX: z
    .string()
    .regex(/^[A-Z]{2,8}$/)
    .default('BN'),
  BILLING_PAYMENT_TERMS_DAYS: z.coerce.number().int().min(0).max(90).default(14),
  BILLING_CLOCK_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  /** Online payments are off until both Stripe values are set. */
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
});

export type TenancyConfig = z.infer<typeof tenancyEnvSchema>;

/** Rules that depend on several settings at once. */
export function assertTenancyConfig(config: TenancyConfig): void {
  if ((config.STRIPE_SECRET_KEY === undefined) !== (config.STRIPE_WEBHOOK_SECRET === undefined)) {
    throw new Error('Set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET together');
  }
  if (config.NODE_ENV === 'production') {
    if (config.PUBLIC_SCHEME !== 'https' || config.PUBLIC_PORT !== undefined) {
      throw new Error('Production uses https addresses without a port');
    }
    if (config.STRIPE_SECRET_KEY?.includes('_test_')) {
      throw new Error('Production must not use a Stripe test key');
    }
  }
}

/** The address people use for an organisation. */
export function tenantOrigin(config: TenancyConfig, slug: string): string {
  const port = config.PUBLIC_PORT === undefined ? '' : `:${config.PUBLIC_PORT}`;
  return `${config.PUBLIC_SCHEME}://${slug}.${config.PLATFORM_BASE_DOMAIN}${port}`;
}

export const SERVICE_NAME = 'tenancy-billing';
export const SERVICE_VERSION = '0.2.0';
export const TENANCY_CONFIG = Symbol('TENANCY_CONFIG');
