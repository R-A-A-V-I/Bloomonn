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
import { BillingController, WebhooksController } from './billing.controllers.js';
import { Entitlements } from './entitlements.js';
import { GatewayGuard } from './guard.js';
import type { IdentityClient } from './identity-client.js';
import { PlatformController } from './platform.controllers.js';
import { ProblemFilter } from './problem.filter.js';
import type { RateLimiter } from './rate-limit.js';
import type { TenantDirectory } from './tenants.js';
import {
  AUDIT_UPSTREAM,
  BILLING_UPSTREAM,
  CONTROL_PLANE_UPSTREAM,
  ENTITLEMENTS,
  GATEWAY_CONFIG,
  IDENTITY_CLIENT,
  RATE_LIMITER,
  TENANT_DIRECTORY,
  VALKEY,
} from './tokens.js';
import type { GrpcUpstream } from '@bloomonn/grpc';

export interface GatewayDeps {
  config: GatewayConfig;
  logger: Logger;
  identity: IdentityClient;
  audit: GrpcUpstream;
  billing: GrpcUpstream;
  controlPlane: GrpcUpstream;
  tenants: TenantDirectory;
  limiter: RateLimiter;
  valkey: Redis;
}

/** Every controller, so the route tests cannot miss one. */
export const GATEWAY_CONTROLLERS = [
  HealthController,
  MeController,
  InvitationsController,
  AuditController,
  BillingController,
  WebhooksController,
  PlatformController,
] as const;

@Module({})
export class GatewayModule {
  static register(deps: GatewayDeps): DynamicModule {
    return {
      module: GatewayModule,
      controllers: [...GATEWAY_CONTROLLERS],
      providers: [
        { provide: GATEWAY_CONFIG, useValue: deps.config },
        { provide: IDENTITY_CLIENT, useValue: deps.identity },
        { provide: AUDIT_UPSTREAM, useValue: deps.audit },
        { provide: BILLING_UPSTREAM, useValue: deps.billing },
        { provide: CONTROL_PLANE_UPSTREAM, useValue: deps.controlPlane },
        { provide: ENTITLEMENTS, useValue: new Entitlements(deps.billing) },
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
