#!/usr/bin/env node
/**
 * Entry point. Telemetry starts before gRPC and pg are imported, so their instrumentation attaches.
 */
import 'reflect-metadata';
import { loadConfig } from '@bloomonn/service-kit';
import { createLogger, startTelemetry } from '@bloomonn/observability';
import { SERVICE_NAME, SERVICE_VERSION, documentsEnvSchema } from './config.js';

const config = loadConfig(documentsEnvSchema);
const telemetry = config.OTEL_EXPORTER_OTLP_ENDPOINT
  ? startTelemetry({
      serviceName: SERVICE_NAME,
      serviceVersion: SERVICE_VERSION,
      endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
    })
  : undefined;
const logger = createLogger({ service: SERVICE_NAME, level: config.LOG_LEVEL });

try {
  const { createDocumentsService } = await import('./server.js');
  const service = await createDocumentsService(config, logger);
  // SIGTERM and SIGINT close the server gracefully (enableShutdownHooks in the service kit).
  await service.start();
} catch (error) {
  logger.fatal({ err: error }, 'documents service failed to start');
  await telemetry?.shutdown();
  process.exit(1);
}
