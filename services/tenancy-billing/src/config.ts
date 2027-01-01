import { z } from 'zod';
import { defineServiceEnv } from '@bloomonn/service-kit';

export const tenancyEnvSchema = defineServiceEnv({
  /** Tenants live at `<slug>.<PLATFORM_BASE_DOMAIN>`, for example `bloomonn.com`. */
  PLATFORM_BASE_DOMAIN: z
    .string()
    .toLowerCase()
    .regex(/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, 'a DNS name'),
});

export type TenancyConfig = z.infer<typeof tenancyEnvSchema>;

export const SERVICE_NAME = 'tenancy-billing';
export const SERVICE_VERSION = '0.1.0';
export const TENANCY_CONFIG = Symbol('TENANCY_CONFIG');
