import { Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { Database } from '@bloomonn/db';
import { AuditController } from './audit.controller.js';
import { AuditService } from './audit.service.js';

class DatabaseLifecycle implements OnApplicationShutdown {
  constructor(@Inject(Database) private readonly db: Database) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.close();
  }
}

/** Root module. Dependencies are built by the caller so startup checks run before listening. */
@Module({})
export class AuditModule {
  static register(service: AuditService, db: Database): DynamicModule {
    return {
      module: AuditModule,
      controllers: [AuditController],
      providers: [
        { provide: AuditService, useValue: service },
        { provide: Database, useValue: db },
        DatabaseLifecycle,
      ],
    };
  }
}
