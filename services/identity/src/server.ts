import type { Server } from 'node:http';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { EVENT_TOPICS } from '@bloomonn/contracts';
import { Database } from '@bloomonn/db';
import { startOutboxPublisher } from '@bloomonn/messaging';
import type { Logger } from '@bloomonn/observability';
import { createGrpcService, type GrpcService } from '@bloomonn/service-kit';
import { IdentityModule } from './app.module.js';
import { createAuth, type Auth } from './auth.js';
import { assertIdentityConfig, SERVICE_NAME, type IdentityConfig } from './config.js';
import { createEmailSender, type EmailSender } from './email.js';
import { close, createAuthHttpServer, listen } from './http.js';
import { CONTEXT_FREE_METHODS } from './identity.controller.js';
import { IdentityService } from './identity.service.js';

const protoFile = fileURLToPath(
  import.meta.resolve('@bloomonn/contracts/proto/platform/identity/v1/identity.proto'),
);
const protoRoot = dirname(dirname(dirname(dirname(protoFile))));

export const HEALTH_SERVICE_NAME = 'platform.identity.v1.IdentityService';

export interface IdentityRuntime {
  grpc: GrpcService;
  http: Server;
  auth: Auth;
  identity: IdentityService;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Builds the identity service: gRPC API for other services and Better Auth's HTTP API for the
 * gateway. Refuses a database role that could bypass row-level security.
 */
export async function createIdentityService(
  config: IdentityConfig,
  logger: Logger,
  options: { grpcUrl?: string; httpAddress?: string; email?: EmailSender } = {},
): Promise<IdentityRuntime> {
  assertIdentityConfig(config);
  const db = new Database({
    connectionString: config.DATABASE_URL,
    cellId: config.CELL_ID,
    applicationName: SERVICE_NAME,
    maxConnections: config.DATABASE_MAX_CONNECTIONS,
  });
  const authPool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    application_name: `${SERVICE_NAME}-auth`,
    max: config.DATABASE_MAX_CONNECTIONS,
  });
  try {
    await db.assertSafeRuntimeRole();
  } catch (error) {
    await Promise.all([db.close(), authPool.end()]);
    throw error;
  }
  const email = options.email ?? createEmailSender(config);
  const auth = createAuth({ config, pool: authPool, email, logger });
  const identity = new IdentityService(auth, db, email, config, logger);
  const grpc = await createGrpcService({
    module: IdentityModule.register(identity, db),
    protoPackage: 'platform.identity.v1',
    protoPath: protoFile,
    includeDirs: [protoRoot],
    healthServices: [HEALTH_SERVICE_NAME],
    contextFreeMethods: CONTEXT_FREE_METHODS,
    config,
    logger,
    ...(options.grpcUrl ? { url: options.grpcUrl } : {}),
  });
  const http = createAuthHttpServer(auth, logger, config.PLATFORM_BASE_DOMAIN);
  const httpAddress = options.httpAddress ?? config.AUTH_HTTP_BIND_ADDRESS;
  let publisher: Awaited<ReturnType<typeof startOutboxPublisher>> | undefined;

  return {
    grpc,
    http,
    auth,
    identity,
    async start() {
      publisher = await startOutboxPublisher({
        database: db,
        brokers: config.KAFKA_BROKERS,
        clientId: SERVICE_NAME,
        replicationFactor: config.KAFKA_REPLICATION_FACTOR,
        topics: EVENT_TOPICS.identity,
        onError: (error) => logger.error({ err: error }, 'outbox relay error'),
        onFailedEvent: (eventId) => logger.error({ eventId }, 'outbox event failed permanently'),
      });
      await listen(http, httpAddress);
      await grpc.start();
      logger.info({ httpAddress }, 'auth HTTP API listening');
    },
    async stop() {
      await close(http);
      await publisher?.stop();
      await grpc.shutdown();
      await authPool.end();
    },
  };
}
