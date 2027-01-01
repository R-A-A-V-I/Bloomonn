import { Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { Database } from '@bloomonn/db';
import { IdentityController } from './identity.controller.js';
import { IdentityService } from './identity.service.js';

class DatabaseLifecycle implements OnApplicationShutdown {
  constructor(@Inject(Database) private readonly db: Database) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.close();
  }
}

/** Root module. Dependencies are built by the caller so startup checks run before listening. */
@Module({})
export class IdentityModule {
  static register(identity: IdentityService, db: Database): DynamicModule {
    return {
      module: IdentityModule,
      controllers: [IdentityController],
      providers: [
        { provide: IdentityService, useValue: identity },
        { provide: Database, useValue: db },
        DatabaseLifecycle,
      ],
    };
  }
}
