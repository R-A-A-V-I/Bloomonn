import { z } from 'zod';
import { defineServiceEnv, kafkaEnvShape } from '@bloomonn/service-kit';

export const auditEnvSchema = defineServiceEnv({
  ...kafkaEnvShape,
  /** Consumer group; one per deployment of the audit service in a cell. */
  AUDIT_CONSUMER_GROUP: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{2,62}$/)
    .default('audit'),
  /** Signs page cursors (base64, at least 32 bytes). Keep it in the secret store. */
  PAGE_CURSOR_SECRET: z
    .string()
    .transform((value) => Buffer.from(value, 'base64'))
    .refine((buffer) => buffer.length >= 32, 'must decode to at least 32 bytes'),
});

export type AuditConfig = z.infer<typeof auditEnvSchema>;

export const SERVICE_NAME = 'audit';
export const SERVICE_VERSION = '0.1.0';
