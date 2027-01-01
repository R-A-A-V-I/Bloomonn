import { Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { Database } from '@bloomonn/db';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';

class DatabaseLifecycle implements OnApplicationShutdown {
  constructor(@Inject(Database) private readonly db: Database) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.close();
  }
}

/** Root module. Dependencies are built by the caller so startup checks run before listening. */
@Module({})
export class DocumentsModule {
  static register(service: DocumentsService, db: Database): DynamicModule {
    return {
      module: DocumentsModule,
      controllers: [DocumentsController],
      providers: [
        { provide: DocumentsService, useValue: service },
        { provide: Database, useValue: db },
        DatabaseLifecycle,
      ],
    };
  }
}
