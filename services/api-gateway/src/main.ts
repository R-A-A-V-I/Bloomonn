#!/usr/bin/env node
/**
 * Entry point. Telemetry starts before HTTP and gRPC are imported, so their instrumentation attaches.
 */
import 'reflect-metadata';
import { loadConfig } from '@bloomonn/service-kit';
import { createLogger, startTelemetry } from '@bloomonn/observability';
import { SERVICE_NAME, SERVICE_VERSION, gatewayEnvSchema } from './config.js';

const config = loadConfig(gatewayEnvSchema);
const telemetry = config.OTEL_EXPORTER_OTLP_ENDPOINT
  ? startTelemetry({
      serviceName: SERVICE_NAME,
      serviceVersion: SERVICE_VERSION,
      endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
    })
  : undefined;
const logger = createLogger({ service: SERVICE_NAME, level: config.LOG_LEVEL });

try {
  const { createGateway } = await import('./server.js');
  const gateway = await createGateway(config, logger);
  // SIGTERM and SIGINT close the server gracefully (enableShutdownHooks).
  await gateway.start();
} catch (error) {
  logger.fatal({ err: error }, 'gateway failed to start');
  await telemetry?.shutdown();
  process.exit(1);
}
