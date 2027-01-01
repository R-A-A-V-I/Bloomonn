import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGrpcService, type GrpcService } from '@bloomonn/service-kit';
import type { Logger } from '@bloomonn/observability';
import { createDatabase, TenancyModule } from './app.module.js';
import type { TenancyConfig } from './config.js';
import { CONTEXT_FREE_METHODS } from './registry.controller.js';

const protoFile = fileURLToPath(
  import.meta.resolve('@bloomonn/contracts/proto/platform/tenancy/v1/tenancy.proto'),
);
// The proto root (the folder holding `platform/`), so imports between contract files resolve.
const protoRoot = dirname(dirname(dirname(dirname(protoFile))));

export const HEALTH_SERVICE_NAME = 'platform.tenancy.v1.TenantRegistryService';

/**
 * Builds the tenancy service. Refuses to start with a database role that could bypass row-level
 * security. Call `start()` on the result to listen.
 */
export async function createTenancyService(
  config: TenancyConfig,
  logger: Logger,
  options: { url?: string } = {},
): Promise<GrpcService> {
  const db = createDatabase(config);
  try {
    await db.assertSafeRuntimeRole();
  } catch (error) {
    await db.close();
    throw error;
  }
  return createGrpcService({
    module: TenancyModule.register(config, db),
    protoPackage: 'platform.tenancy.v1',
    protoPath: protoFile,
    includeDirs: [protoRoot],
    healthServices: [HEALTH_SERVICE_NAME],
    contextFreeMethods: CONTEXT_FREE_METHODS,
    config,
    logger,
    ...(options.url ? { url: options.url } : {}),
  });
}
