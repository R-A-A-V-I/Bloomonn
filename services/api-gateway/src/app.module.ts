import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import type { Redis } from 'iovalkey';
import type { Logger } from '@bloomonn/observability';
import type { GatewayConfig } from './config.js';
import { TenantContextHttpInterceptor } from './context.interceptor.js';
import {
  AuditController,
  HealthController,
  InvitationsController,
  MeController,
} from './controllers.js';
import { GatewayGuard } from './guard.js';
import type { IdentityClient } from './identity-client.js';
import { ProblemFilter } from './problem.filter.js';
import type { RateLimiter } from './rate-limit.js';
import type { TenantDirectory } from './tenants.js';
import {
  AUDIT_UPSTREAM,
  GATEWAY_CONFIG,
  IDENTITY_CLIENT,
  RATE_LIMITER,
  TENANT_DIRECTORY,
  VALKEY,
} from './tokens.js';
import type { GrpcUpstream } from './upstream.js';

export interface GatewayDeps {
  config: GatewayConfig;
  logger: Logger;
  identity: IdentityClient;
  audit: GrpcUpstream;
  tenants: TenantDirectory;
  limiter: RateLimiter;
  valkey: Redis;
}

@Module({})
export class GatewayModule {
  static register(deps: GatewayDeps): DynamicModule {
    return {
      module: GatewayModule,
      controllers: [HealthController, MeController, InvitationsController, AuditController],
      providers: [
        { provide: GATEWAY_CONFIG, useValue: deps.config },
        { provide: IDENTITY_CLIENT, useValue: deps.identity },
        { provide: AUDIT_UPSTREAM, useValue: deps.audit },
        { provide: TENANT_DIRECTORY, useValue: deps.tenants },
        { provide: RATE_LIMITER, useValue: deps.limiter },
        { provide: VALKEY, useValue: deps.valkey },
        { provide: APP_GUARD, useClass: GatewayGuard },
        { provide: APP_INTERCEPTOR, useClass: TenantContextHttpInterceptor },
        { provide: APP_FILTER, useValue: new ProblemFilter(deps.logger) },
      ],
    };
  }
}
