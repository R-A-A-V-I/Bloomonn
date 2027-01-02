import {
  Inject,
  Module,
  type BeforeApplicationShutdown,
  type DynamicModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Database } from '@bloomonn/db';
import { BillingController } from './billing.controller.js';
import { BillingService } from './billing.service.js';
import { SERVICE_NAME, TENANCY_CONFIG, type TenancyConfig } from './config.js';
import { ControlPlaneController } from './controlplane.controller.js';
import { ControlPlaneService } from './controlplane.service.js';
import { ProvisioningService } from './provisioning.js';
import { TenantRegistryController } from './registry.controller.js';
import { TenantRegistryRepository } from './registry.repository.js';

/** Background work (workers, outbox relay) and clients to stop before the database closes. */
export class Background {
  private readonly stops: (() => Promise<void> | void)[] = [];

  onStop(stop: () => Promise<void> | void): void {
    this.stops.push(stop);
  }

  async stop(): Promise<void> {
    for (const stop of this.stops.splice(0)) await stop();
  }
}

class Lifecycle implements BeforeApplicationShutdown, OnApplicationShutdown {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Background) private readonly background: Background,
  ) {}

  async beforeApplicationShutdown(): Promise<void> {
    await this.background.stop();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.db.close();
  }
}

export interface TenancyParts {
  config: TenancyConfig;
  db: Database;
  background: Background;
  billing: BillingService;
  provisioning: ProvisioningService;
  controlPlane: ControlPlaneService;
}

/** Root module. The parts are created by the caller so startup checks run before listening. */
@Module({})
export class TenancyModule {
  static register(parts: TenancyParts): DynamicModule {
    return {
      module: TenancyModule,
      controllers: [TenantRegistryController, BillingController, ControlPlaneController],
      providers: [
        { provide: TENANCY_CONFIG, useValue: parts.config },
        { provide: Database, useValue: parts.db },
        { provide: Background, useValue: parts.background },
        { provide: BillingService, useValue: parts.billing },
        { provide: ProvisioningService, useValue: parts.provisioning },
        { provide: ControlPlaneService, useValue: parts.controlPlane },
        {
          provide: TenantRegistryRepository,
          useFactory: (database: Database) => new TenantRegistryRepository(database),
          inject: [Database],
        },
        Lifecycle,
      ],
    };
  }
}

export function createDatabase(config: TenancyConfig): Database {
  return new Database({
    connectionString: config.DATABASE_URL,
    cellId: config.CELL_ID,
    applicationName: SERVICE_NAME,
    maxConnections: config.DATABASE_MAX_CONNECTIONS,
  });
}
