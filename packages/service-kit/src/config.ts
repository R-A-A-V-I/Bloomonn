import { z } from 'zod';
import type { MtlsFiles } from '@bloomonn/grpc';

export class ConfigError extends Error {
  constructor(problems: readonly string[]) {
    super(`Invalid service configuration:\n  ${problems.join('\n  ')}`);
    this.name = 'ConfigError';
  }
}

const hostPort = /^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):\d{1,5}$/;
const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

/**
 * Settings every service reads. Each service adds its own with `defineServiceEnv`.
 * Secrets come from the environment at deploy time and are never logged (ADR-0009).
 */
export const baseServiceEnvShape = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** The cell this instance serves (ADR-0006). */
  CELL_ID: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'lowercase letters, digits and dashes'),
  GRPC_BIND_ADDRESS: z.string().regex(hostPort, 'host:port').default('127.0.0.1:50051'),
  /** Runtime (`_app`) role. Never the owner role: RLS must apply (ADR-0005). */
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/ }),
  DATABASE_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(200).default(10),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  GRPC_TLS_CA_PATH: z.string().min(1).optional(),
  GRPC_TLS_CERT_PATH: z.string().min(1).optional(),
  GRPC_TLS_KEY_PATH: z.string().min(1).optional(),
  /** Local development only. Refused in production. */
  GRPC_INSECURE_LOCAL: flag,
} as const;

/** Settings for services that publish or consume events. Spread into `defineServiceEnv`. */
export const kafkaEnvShape = {
  /** Comma-separated host:port list. */
  KAFKA_BROKERS: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((broker) => broker.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().regex(hostPort, 'host:port')).min(1)),
  /** 1 locally, 3 in production. */
  KAFKA_REPLICATION_FACTOR: z.coerce.number().int().min(1).max(5).default(1),
} as const;

type BaseShape = typeof baseServiceEnvShape;
export type BaseServiceConfig = z.infer<z.ZodObject<BaseShape>>;

/** Settings for an edge service (the gateway): no database of its own and no gRPC server. */
export const edgeServiceEnvShape = {
  NODE_ENV: baseServiceEnvShape.NODE_ENV,
  CELL_ID: baseServiceEnvShape.CELL_ID,
  LOG_LEVEL: baseServiceEnvShape.LOG_LEVEL,
  OTEL_EXPORTER_OTLP_ENDPOINT: baseServiceEnvShape.OTEL_EXPORTER_OTLP_ENDPOINT,
  GRPC_TLS_CA_PATH: baseServiceEnvShape.GRPC_TLS_CA_PATH,
  GRPC_TLS_CERT_PATH: baseServiceEnvShape.GRPC_TLS_CERT_PATH,
  GRPC_TLS_KEY_PATH: baseServiceEnvShape.GRPC_TLS_KEY_PATH,
  GRPC_INSECURE_LOCAL: baseServiceEnvShape.GRPC_INSECURE_LOCAL,
} as const;

type TlsSettings = Pick<
  BaseServiceConfig,
  | 'NODE_ENV'
  | 'GRPC_TLS_CA_PATH'
  | 'GRPC_TLS_CERT_PATH'
  | 'GRPC_TLS_KEY_PATH'
  | 'GRPC_INSECURE_LOCAL'
>;

/** TLS files all or none; mTLS mandatory in production; the insecure flag only outside it. */
function checkTls(env: TlsSettings, ctx: z.RefinementCtx): void {
  const tls = [env.GRPC_TLS_CA_PATH, env.GRPC_TLS_CERT_PATH, env.GRPC_TLS_KEY_PATH];
  const present = tls.filter((value) => value !== undefined).length;
  if (present !== 0 && present !== 3) {
    ctx.addIssue({
      code: 'custom',
      path: ['GRPC_TLS_CA_PATH'],
      message: 'set GRPC_TLS_CA_PATH, GRPC_TLS_CERT_PATH and GRPC_TLS_KEY_PATH together',
    });
  }
  if (env.NODE_ENV === 'production') {
    if (env.GRPC_INSECURE_LOCAL) {
      ctx.addIssue({
        code: 'custom',
        path: ['GRPC_INSECURE_LOCAL'],
        message: 'not allowed in production',
      });
    }
    if (present !== 3) {
      ctx.addIssue({
        code: 'custom',
        path: ['GRPC_TLS_CA_PATH'],
        message: 'mTLS is required in production',
      });
    }
  } else if (present !== 3 && !env.GRPC_INSECURE_LOCAL) {
    ctx.addIssue({
      code: 'custom',
      path: ['GRPC_TLS_CA_PATH'],
      message: 'set the mTLS files, or GRPC_INSECURE_LOCAL=true for local development',
    });
  }
}

/**
 * Builds a service's environment schema: the base settings plus `extra`, with the cross-field rules
 * (TLS files all or none, TLS mandatory in production).
 */
export function defineServiceEnv<E extends z.ZodRawShape>(extra: E) {
  return z
    .object({ ...baseServiceEnvShape, ...extra })
    .superRefine((parsed, ctx) => checkTls(parsed as unknown as TlsSettings, ctx));
}

/** Like `defineServiceEnv`, for an edge service with no database and no gRPC server. */
export function defineEdgeEnv<E extends z.ZodRawShape>(extra: E) {
  return z
    .object({ ...edgeServiceEnvShape, ...extra })
    .superRefine((parsed, ctx) => checkTls(parsed as unknown as TlsSettings, ctx));
}

/**
 * Parses the environment. Errors name the setting and the rule, never the value, so a mistyped
 * secret does not end up in logs.
 */
export function loadConfig<S extends z.ZodType>(
  schema: S,
  env: Record<string, string | undefined> = process.env,
): z.infer<S> {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  return result.data;
}

export function mtlsFiles(config: TlsSettings): MtlsFiles | undefined {
  const { GRPC_TLS_CA_PATH, GRPC_TLS_CERT_PATH, GRPC_TLS_KEY_PATH } = config;
  if (!GRPC_TLS_CA_PATH || !GRPC_TLS_CERT_PATH || !GRPC_TLS_KEY_PATH) return undefined;
  return { caPath: GRPC_TLS_CA_PATH, certPath: GRPC_TLS_CERT_PATH, keyPath: GRPC_TLS_KEY_PATH };
}
