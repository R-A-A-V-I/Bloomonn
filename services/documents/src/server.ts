import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClientCredentials } from '@bloomonn/grpc';
import { EVENT_TOPICS } from '@bloomonn/contracts';
import { Database } from '@bloomonn/db';
import { startOutboxPublisher } from '@bloomonn/messaging';
import type { Logger } from '@bloomonn/observability';
import { createGrpcService, mtlsFiles, type GrpcService } from '@bloomonn/service-kit';
import { DocumentsModule } from './app.module.js';
import { assertDocumentsConfig, SERVICE_NAME, type DocumentsConfig } from './config.js';
import { DocumentsService, type RegionLookup } from './documents.service.js';
import { ClamdScanner, type Scanner } from './scanner.js';
import { DocumentStorage } from './storage.js';
import { TenantRegionLookup } from './tenancy-client.js';

const protoFile = fileURLToPath(
  import.meta.resolve('@bloomonn/contracts/proto/platform/documents/v1/documents.proto'),
);
const protoRoot = dirname(dirname(dirname(dirname(protoFile))));

export const HEALTH_SERVICE_NAME = 'platform.documents.v1.DocumentsService';

export interface DocumentsRuntime {
  grpc: GrpcService;
  service: DocumentsService;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Builds the documents service. Refuses a database role that could bypass row-level security. */
export async function createDocumentsService(
  config: DocumentsConfig,
  logger: Logger,
  options: { grpcUrl?: string; scanner?: Scanner; regions?: RegionLookup } = {},
): Promise<DocumentsRuntime> {
  assertDocumentsConfig(config);
  const db = new Database({
    connectionString: config.DATABASE_URL,
    cellId: config.CELL_ID,
    applicationName: SERVICE_NAME,
    maxConnections: config.DATABASE_MAX_CONNECTIONS,
  });
  try {
    await db.assertSafeRuntimeRole();
  } catch (error) {
    await db.close();
    throw error;
  }
  const tenancy = options.regions
    ? undefined
    : new TenantRegionLookup(
        config.TENANCY_GRPC_ADDRESS,
        await createClientCredentials(mtlsFiles(config), {
          insecureLocalDevelopment: config.GRPC_INSECURE_LOCAL,
        }),
      );
  const regions = options.regions ?? (tenancy as TenantRegionLookup);
  const service = new DocumentsService(
    db,
    new DocumentStorage(config),
    options.scanner ?? ClamdScanner.fromAddress(config.CLAMD_ADDRESS),
    regions,
    config.MAX_UPLOAD_BYTES,
    logger,
  );
  const grpc = await createGrpcService({
    module: DocumentsModule.register(service, db),
    protoPackage: 'platform.documents.v1',
    protoPath: protoFile,
    includeDirs: [protoRoot],
    healthServices: [HEALTH_SERVICE_NAME],
    config,
    logger,
    ...(options.grpcUrl ? { url: options.grpcUrl } : {}),
  });
  let publisher: Awaited<ReturnType<typeof startOutboxPublisher>> | undefined;
  return {
    grpc,
    service,
    async start() {
      publisher = await startOutboxPublisher({
        database: db,
        brokers: config.KAFKA_BROKERS,
        clientId: SERVICE_NAME,
        replicationFactor: config.KAFKA_REPLICATION_FACTOR,
        topics: EVENT_TOPICS.documents,
        onError: (error) => logger.error({ err: error }, 'outbox relay error'),
        onFailedEvent: (eventId) => logger.error({ eventId }, 'outbox event failed permanently'),
      });
      await grpc.start();
    },
    async stop() {
      await publisher?.stop();
      await grpc.shutdown();
      tenancy?.close();
    },
  };
}
