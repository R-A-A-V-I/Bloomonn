import 'reflect-metadata';
import type { DynamicModule, INestMicroservice, Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import type { Server } from '@grpc/grpc-js';
import { HealthImplementation } from 'grpc-health-check';
import { createServerCredentials, TenantContextInterceptor } from '@bloomonn/grpc';
import type { Logger } from '@bloomonn/observability';
import { mtlsFiles, type BaseServiceConfig } from './config.js';
import { ErrorLoggingInterceptor } from './error-logging.js';
import { NestLoggerAdapter } from './nest-logger.js';

export interface GrpcServiceOptions {
  /** Root NestJS module of the service. */
  module: Type<unknown> | DynamicModule;
  /** Protobuf package names served, for example `platform.tenancy.v1`. */
  protoPackage: string | string[];
  /** Absolute paths of the .proto files that define them. */
  protoPath: string | string[];
  /** Directories that imports in those files resolve against. */
  includeDirs?: string[];
  /** Fully qualified service names reported by the gRPC health service. */
  healthServices: readonly string[];
  /** Handler method names that run without tenant context (see TenantContextInterceptor). */
  contextFreeMethods?: readonly string[];
  config: BaseServiceConfig;
  logger: Logger;
  /** Override the bind address, for tests. */
  url?: string;
}

export interface GrpcService {
  app: INestMicroservice;
  health: HealthImplementation;
  /** Starts listening, then reports SERVING. */
  start(): Promise<void>;
  /** Marks every service NOT_SERVING, then stops accepting calls and drains those in progress. */
  shutdown(): Promise<void>;
}

/**
 * Creates a service from the template: NestJS gRPC transport with mutual TLS, tenant context on
 * every call, the standard gRPC health service, redacting logs and graceful shutdown on SIGTERM.
 * Call `start()` on the result.
 */
export async function createGrpcService(options: GrpcServiceOptions): Promise<GrpcService> {
  const { config, logger } = options;
  const credentials = await createServerCredentials(mtlsFiles(config), {
    insecureLocalDevelopment: config.GRPC_INSECURE_LOCAL,
  });
  const health = new HealthImplementation({ '': 'NOT_SERVING' });
  for (const name of options.healthServices) health.setStatus(name, 'NOT_SERVING');

  const app = await NestFactory.createMicroservice<MicroserviceOptions>(options.module, {
    transport: Transport.GRPC,
    logger: new NestLoggerAdapter(logger),
    options: {
      url: options.url ?? config.GRPC_BIND_ADDRESS,
      package: options.protoPackage,
      protoPath: options.protoPath,
      credentials,
      gracefulShutdown: true,
      gracePeriod: 10_000,
      loader: {
        keepCase: false,
        longs: String,
        enums: Number,
        defaults: true,
        oneofs: true,
        ...(options.includeDirs ? { includeDirs: options.includeDirs } : {}),
      },
      onLoadPackageDefinition: (_pkg: unknown, server: Server) => health.addToServer(server),
    },
  });
  // Outer: tenant context and safe error mapping. Inner: logs the raw error first.
  app.useGlobalInterceptors(
    new TenantContextInterceptor({ contextFreeMethods: options.contextFreeMethods ?? [] }),
    new ErrorLoggingInterceptor(logger),
  );
  app.enableShutdownHooks();

  const setAll = (status: 'SERVING' | 'NOT_SERVING') => {
    health.setStatus('', status);
    for (const name of options.healthServices) health.setStatus(name, status);
  };

  return {
    app,
    health,
    async start() {
      await app.listen();
      setAll('SERVING');
      logger.info({ services: options.healthServices }, 'gRPC service listening');
    },
    async shutdown() {
      setAll('NOT_SERVING');
      await app.close();
    },
  };
}
