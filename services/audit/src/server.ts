import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_EVENT_TOPICS, deadLetterTopicFor } from '@bloomonn/contracts';
import { Database } from '@bloomonn/db';
import {
  ensureTopics,
  IdempotentConsumer,
  KafkaConsumer,
  KafkaProducer,
} from '@bloomonn/messaging';
import type { Logger } from '@bloomonn/observability';
import { createGrpcService, type GrpcService } from '@bloomonn/service-kit';
import { AuditModule } from './app.module.js';
import { AuditService } from './audit.service.js';
import { SERVICE_NAME, type AuditConfig } from './config.js';

const protoFile = fileURLToPath(
  import.meta.resolve('@bloomonn/contracts/proto/platform/audit/v1/audit.proto'),
);
const protoRoot = dirname(dirname(dirname(dirname(protoFile))));

export const HEALTH_SERVICE_NAME = 'platform.audit.v1.AuditService';

export interface AuditRuntime {
  grpc: GrpcService;
  service: AuditService;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Builds the audit service: a Kafka consumer that records every event topic, and the read API.
 * Refuses a database role that could bypass row-level security.
 */
export async function createAuditService(
  config: AuditConfig,
  logger: Logger,
  options: { grpcUrl?: string; topics?: readonly string[] } = {},
): Promise<AuditRuntime> {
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
  const service = new AuditService(db, config.PAGE_CURSOR_SECRET, logger);
  const grpc = await createGrpcService({
    module: AuditModule.register(service, db),
    protoPackage: 'platform.audit.v1',
    protoPath: protoFile,
    includeDirs: [protoRoot],
    healthServices: [HEALTH_SERVICE_NAME],
    config,
    logger,
    ...(options.grpcUrl ? { url: options.grpcUrl } : {}),
  });

  const topics = [...(options.topics ?? ALL_EVENT_TOPICS)];
  const group = config.AUDIT_CONSUMER_GROUP;
  const kafka = { brokers: config.KAFKA_BROKERS, clientId: SERVICE_NAME };
  const deadLetters = new KafkaProducer(kafka);
  const consumer = new KafkaConsumer({ ...kafka, groupId: group });
  const idempotent = new IdempotentConsumer(
    db,
    deadLetters,
    (event, tx) => service.record(event, tx),
    {
      consumerGroup: group,
      onDeadLetter: (message, error) =>
        // Topic and reason only: the message body can hold personal data.
        logger.error({ topic: message.topic, err: error }, 'audit event dead-lettered'),
    },
  );

  return {
    grpc,
    service,
    async start() {
      await ensureTopics(
        {
          ...kafka,
          clientId: `${SERVICE_NAME}-admin`,
          replicationFactor: config.KAFKA_REPLICATION_FACTOR,
        },
        [...topics, ...topics.map((topic) => deadLetterTopicFor(topic, group))],
      );
      await deadLetters.connect();
      await consumer.start(topics, async (message) => {
        await idempotent.handle(message);
      });
      await grpc.start();
    },
    async stop() {
      await consumer.stop();
      await deadLetters.disconnect();
      await grpc.shutdown();
    },
  };
}
