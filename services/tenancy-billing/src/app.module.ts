import { Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { Database } from '@bloomonn/db';
import { SERVICE_NAME, TENANCY_CONFIG, type TenancyConfig } from './config.js';
import { TenantRegistryController } from './registry.controller.js';
import { TenantRegistryRepository } from './registry.repository.js';

class DatabaseLifecycle implements OnApplicationShutdown {
  constructor(@Inject(Database) private readonly db: Database) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.close();
  }
}

/** Root module. The database is created by the caller so startup checks run before listening. */
@Module({})
export class TenancyModule {
  static register(config: TenancyConfig, db: Database): DynamicModule {
    return {
      module: TenancyModule,
      controllers: [TenantRegistryController],
      providers: [
        { provide: TENANCY_CONFIG, useValue: config },
        { provide: Database, useValue: db },
        {
          provide: TenantRegistryRepository,
          useFactory: (database: Database) => new TenantRegistryRepository(database),
          inject: [Database],
        },
        DatabaseLifecycle,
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
