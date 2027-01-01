import { z } from 'zod';
import { DATA_REGIONS } from '@bloomonn/contracts';
import { defineServiceEnv, kafkaEnvShape } from '@bloomonn/service-kit';

const hostPort = /^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):\d{1,5}$/;
const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const regionStorage = z.object({
  bucket: z.string().min(3).max(63),
  /** Omit for AWS S3 itself; set for a compatible store (local RustFS). */
  endpoint: z.url().optional(),
  /** KMS key ARN for SSE-KMS (ADR-0009). Required in production. */
  kmsKeyId: z.string().min(1).optional(),
});

const sensitiveStorage = z
  .string()
  .transform((value, ctx) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'must be JSON' });
      return z.NEVER;
    }
  })
  .pipe(z.record(z.string().regex(/^[a-z]{2}-[a-z]+-\d$/), regionStorage));

export const documentsEnvSchema = defineServiceEnv({
  ...kafkaEnvShape,
  /** Tenant registry, for each tenant's default data region. */
  TENANCY_GRPC_ADDRESS: z.string().regex(hostPort, 'host:port'),
  /** Cloudflare R2 (S3 API) for general files. */
  GENERAL_STORAGE_ENDPOINT: z.url(),
  GENERAL_STORAGE_REGION: z.string().default('auto'),
  GENERAL_STORAGE_BUCKET: z.string().min(3).max(63),
  GENERAL_STORAGE_ACCESS_KEY_ID: z.string().min(1),
  GENERAL_STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
  /**
   * Sensitive files per data region, as JSON:
   * {"ap-south-1":{"bucket":"bloomonn-hr-ap-south-1","kmsKeyId":"arn:aws:kms:..."}}
   */
  SENSITIVE_STORAGE: sensitiveStorage,
  SENSITIVE_STORAGE_ACCESS_KEY_ID: z.string().min(1),
  SENSITIVE_STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
  /** Path-style URLs, for local S3-compatible stores only. */
  STORAGE_FORCE_PATH_STYLE: flag,
  CLAMD_ADDRESS: z.string().regex(hostPort, 'host:port').default('127.0.0.1:3310'),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(100 * 1024 * 1024)
    .default(25 * 1024 * 1024),
});

export type DocumentsConfig = z.infer<typeof documentsEnvSchema>;

/** Rules that span several settings. */
export function assertDocumentsConfig(config: DocumentsConfig): void {
  for (const region of DATA_REGIONS) {
    if (!config.SENSITIVE_STORAGE[region]) {
      throw new Error(`SENSITIVE_STORAGE has no entry for live data region ${region}`);
    }
  }
  if (config.NODE_ENV === 'production') {
    if (config.STORAGE_FORCE_PATH_STYLE)
      throw new Error('Path-style storage is for local use only');
    if (!config.GENERAL_STORAGE_ENDPOINT.startsWith('https://')) {
      throw new Error('GENERAL_STORAGE_ENDPOINT must use https');
    }
    for (const [region, storage] of Object.entries(config.SENSITIVE_STORAGE)) {
      if (!storage.kmsKeyId) throw new Error(`SENSITIVE_STORAGE.${region}.kmsKeyId is required`);
      if (storage.endpoint && !storage.endpoint.startsWith('https://')) {
        throw new Error(`SENSITIVE_STORAGE.${region}.endpoint must use https`);
      }
    }
  }
}

export const SERVICE_NAME = 'documents';
export const SERVICE_VERSION = '0.1.0';
