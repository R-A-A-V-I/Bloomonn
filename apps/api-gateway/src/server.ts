import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Redis } from 'iovalkey';
import { createClientCredentials, GrpcUpstream } from '@bloomonn/grpc';
import type { Logger } from '@bloomonn/observability';
import { mtlsFiles, NestLoggerAdapter } from '@bloomonn/service-kit';
import { GatewayModule } from './app.module.js';
import { registerAuthProxy } from './auth-proxy.js';
import { assertGatewayConfig, type GatewayConfig } from './config.js';
import { registerEdge } from './edge.js';
import { IdentityClient } from './identity-client.js';
import { MemoryRateLimiter, ResilientRateLimiter, ValkeyRateLimiter } from './rate-limit.js';
import { TenantDirectory } from './tenants.js';

const PROTO = '@bloomonn/contracts/proto/platform';

export interface GatewayRuntime {
  app: NestFastifyApplication;
  start(): Promise<void>;
  stop(): Promise<void>;
}

function splitAddress(address: string): { host: string; port: number } {
  const colon = address.lastIndexOf(':');
  return {
    host: address.slice(0, colon).replace(/^\[|\]$/g, ''),
    port: Number(address.slice(colon + 1)),
  };
}

export async function createGateway(
  config: GatewayConfig,
  logger: Logger,
  options: { httpAddress?: string } = {},
): Promise<GatewayRuntime> {
  assertGatewayConfig(config);
  const credentials = await createClientCredentials(mtlsFiles(config), {
    insecureLocalDevelopment: config.GRPC_INSECURE_LOCAL,
  });
  const tenancy = new GrpcUpstream(
    `${PROTO}/tenancy/v1/tenancy.proto`,
    'platform.tenancy.v1.TenantRegistryService',
    config.TENANCY_GRPC_ADDRESS,
    credentials,
  );
  // Billing and the control plane live in the tenancy service.
  const billing = new GrpcUpstream(
    `${PROTO}/billing/v1/billing.proto`,
    'platform.billing.v1.BillingService',
    config.TENANCY_GRPC_ADDRESS,
    credentials,
  );
  const controlPlane = new GrpcUpstream(
    `${PROTO}/controlplane/v1/controlplane.proto`,
    'platform.controlplane.v1.ControlPlaneService',
    config.TENANCY_GRPC_ADDRESS,
    credentials,
  );
  const identityUpstream = new GrpcUpstream(
    `${PROTO}/identity/v1/identity.proto`,
    'platform.identity.v1.IdentityService',
    config.IDENTITY_GRPC_ADDRESS,
    credentials,
  );
  const audit = new GrpcUpstream(
    `${PROTO}/audit/v1/audit.proto`,
    'platform.audit.v1.AuditService',
    config.AUDIT_GRPC_ADDRESS,
    credentials,
  );
  const valkey = new Redis(config.VALKEY_URL, {
    lazyConnect: true,
    connectTimeout: 2_000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  // Connection errors are reported by the rate limiter; this only keeps them out of stderr.
  valkey.on('error', () => undefined);
  const limiter = new ResilientRateLimiter(
    new ValkeyRateLimiter(valkey, `rl:${config.CELL_ID}`),
    new MemoryRateLimiter(),
    logger,
  );
  const tenants = new TenantDirectory(tenancy);

  const adapter = new FastifyAdapter({
    trustProxy: config.TRUSTED_PROXIES,
    bodyLimit: config.MAX_BODY_BYTES,
    requestTimeout: 30_000,
    connectionTimeout: 15_000,
    maxParamLength: 200,
    logger: false,
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    GatewayModule.register({
      config,
      logger,
      identity: new IdentityClient(identityUpstream),
      audit,
      billing,
      controlPlane,
      tenants,
      limiter,
      valkey,
    }),
    adapter,
    // The raw body is kept for webhook signatures.
    { logger: new NestLoggerAdapter(logger), abortOnError: false, rawBody: true },
  );
  const fastify = app.getHttpAdapter().getInstance();
  registerEdge(fastify, { config, tenants, limiter, logger });
  await registerAuthProxy(fastify, config, logger);
  app.enableShutdownHooks();

  const address = splitAddress(options.httpAddress ?? config.HTTP_BIND_ADDRESS);
  return {
    app,
    async start() {
      try {
        await valkey.connect();
      } catch (error) {
        logger.warn({ err: error }, 'rate limit store unreachable at start; using local counters');
      }
      await app.listen(address.port, address.host);
      logger.info({ address: `${address.host}:${address.port}` }, 'gateway listening');
    },
    async stop() {
      await app.close();
      for (const upstream of [tenancy, billing, controlPlane]) upstream.close();
      identityUpstream.close();
      audit.close();
      valkey.disconnect();
    },
  };
}
