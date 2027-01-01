import { z } from 'zod';
import { defineServiceEnv, kafkaEnvShape } from '@bloomonn/service-kit';

const dnsName = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const hostPort = /^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):\d{1,5}$/;

export const identityEnvSchema = defineServiceEnv({
  ...kafkaEnvShape,
  /** Better Auth HTTP API, reached only through the gateway at /v1/auth. */
  AUTH_HTTP_BIND_ADDRESS: z.string().regex(hostPort, 'host:port').default('127.0.0.1:50072'),
  /** Tenants live at `<slug>.<PLATFORM_BASE_DOMAIN>`. Also the passkey relying party ID. */
  PLATFORM_BASE_DOMAIN: z.string().toLowerCase().regex(dnsName, 'a DNS name'),
  /** Signs session cookies and encrypts auth secrets. 32+ random characters, kept in the secret store. */
  AUTH_SECRET: z.string().min(32, 'at least 32 characters'),
  /** Sign-in session lifetime in seconds. Default 8 hours. */
  AUTH_SESSION_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(900)
    .max(7 * 24 * 3600)
    .default(8 * 3600),
  EMAIL_TRANSPORT: z.enum(['resend', 'smtp']).default('smtp'),
  /** Sender, for example `Bloomonn <no-reply@mail.bloomonn.com>`. */
  EMAIL_FROM: z.string().min(3),
  RESEND_API_KEY: z.string().min(1).optional(),
  /** Local Mailpit only. */
  SMTP_HOST: z.string().default('127.0.0.1'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
});

export type IdentityConfig = z.infer<typeof identityEnvSchema>;

/** Production rules that depend on several settings at once. */
export function assertIdentityConfig(config: IdentityConfig): void {
  if (config.EMAIL_TRANSPORT === 'resend' && !config.RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY is required when EMAIL_TRANSPORT=resend');
  }
  if (config.NODE_ENV === 'production' && config.EMAIL_TRANSPORT !== 'resend') {
    throw new Error('Production sends email through Resend (EMAIL_TRANSPORT=resend)');
  }
}

export const SERVICE_NAME = 'identity';
export const SERVICE_VERSION = '0.1.0';
export const IDENTITY_CONFIG = Symbol('IDENTITY_CONFIG');
