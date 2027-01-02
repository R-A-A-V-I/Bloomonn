import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { authorize, PERMISSION_KEY, PUBLIC_KEY, type Scope } from '@bloomonn/authz';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { ENTITLEMENTS, GATEWAY_CONFIG, IDENTITY_CLIENT, RATE_LIMITER } from './tokens.js';
import type { GatewayConfig } from './config.js';
import {
  AUTHENTICATED_KEY,
  FEATURE_KEY,
  OPERATOR_KEY,
  PLATFORM_PERMISSION_KEY,
  TENANT_OPTIONAL_KEY,
} from './decorators.js';
import { enforceRateLimit } from './edge.js';
import type { Entitlements } from './entitlements.js';
import type { IdentityClient } from './identity-client.js';
import { problem } from './problem.js';
import type { RateLimiter } from './rate-limit.js';
import './state.js';

export const GATEWAY_ACTOR = { type: 'service' as const, id: 'api-gateway' };

/**
 * Deny by default. Every route declares @Public, @Authenticated or @RequirePermission; a route with
 * none is refused. For the others the session is checked by identity (which also checks membership
 * of the tenant and drops privileged roles without MFA), then the permission is checked here, and
 * with @RequireFeature the organisation's plan. Operator routes exist on the console address only and
 * never look at tenant roles.
 */
@Injectable()
export class GatewayGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(IDENTITY_CLIENT) private readonly identity: IdentityClient,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
    @Inject(ENTITLEMENTS) private readonly entitlements: Entitlements,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const flag = (key: string) => this.reflector.getAllAndOverride<boolean>(key, targets) === true;
    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const state = request.gateway;
    const tenant = state.tenant;

    const platformPermission = this.reflector.getAllAndOverride<string | undefined>(
      PLATFORM_PERMISSION_KEY,
      targets,
    );
    if (platformPermission || flag(OPERATOR_KEY)) {
      return this.checkOperator(request, platformPermission);
    }

    if (!tenant && !flag(TENANT_OPTIONAL_KEY)) {
      throw problem(
        'INVALID_ARGUMENT',
        'Use your organisation address or send x-tenant-id',
        'x-tenant-id',
      );
    }
    if (tenant) {
      await enforceRateLimit(
        this.limiter,
        reply,
        'tenant',
        tenant.tenantId,
        this.config.RATE_LIMIT_TENANT_PER_MINUTE,
      );
    }
    if (flag(PUBLIC_KEY)) return true;

    const permission = this.reflector.getAllAndOverride<string | undefined>(
      PERMISSION_KEY,
      targets,
    );
    if (!permission && !flag(AUTHENTICATED_KEY)) {
      throw problem('PERMISSION_DENIED', 'This operation has no permission rule and is refused');
    }
    if (!tenant) throw problem('INVALID_ARGUMENT', 'Choose an organisation', 'x-tenant-id');
    const cookie = typeof request.headers.cookie === 'string' ? request.headers.cookie : '';
    if (!cookie) throw problem('UNAUTHENTICATED', 'Sign-in required');

    const base = {
      tenantId: tenant.tenantId,
      cellId: tenant.cellId,
      correlationId: state.correlationId,
    };
    const principal = await runWithTenantContext({ ...base, actor: GATEWAY_ACTOR }, () =>
      this.identity.resolvePrincipal(cookie),
    );
    const userId = principal.user?.userId;
    if (!userId) throw problem('UNAUTHENTICATED', 'Sign-in required');
    state.principal = principal;

    if (permission) {
      const decision = runWithTenantContext({ ...base, actor: { type: 'user', id: userId } }, () =>
        authorize(
          {
            subjectId: userId,
            tenantId: tenant.tenantId,
            grants: principal.grants.map((grant) => ({
              permission: grant.permission,
              scope: grant.scope as Scope,
            })),
          },
          permission,
        ),
      );
      if (!decision.allowed) {
        throw problem(
          'PERMISSION_DENIED',
          principal.stepUpRequired
            ? 'Verify with your second factor to use this'
            : 'You do not have access to this',
        );
      }
    }
    const feature = this.reflector.getAllAndOverride<string | undefined>(FEATURE_KEY, targets);
    if (feature) {
      const enabled = await runWithTenantContext({ ...base, actor: GATEWAY_ACTOR }, () =>
        this.entitlements.recent(),
      );
      if (!enabled.includes(feature)) {
        throw problem('FAILED_PRECONDITION', "This module is not part of your organisation's plan");
      }
    }
    return true;
  }

  private async checkOperator(
    request: FastifyRequest,
    permission: string | undefined,
  ): Promise<boolean> {
    const state = request.gateway;
    // Elsewhere these routes do not exist.
    if (!state.console) throw problem('NOT_FOUND', 'Not found');
    const cookie = typeof request.headers.cookie === 'string' ? request.headers.cookie : '';
    if (!cookie) throw problem('UNAUTHENTICATED', 'Sign-in required');
    const operator = await this.identity.resolveOperator(cookie, state.correlationId);
    if (!operator.user?.userId) throw problem('UNAUTHENTICATED', 'Sign-in required');
    state.operator = operator;
    if (permission && !operator.permissions.includes(permission)) {
      throw problem(
        'PERMISSION_DENIED',
        operator.stepUpRequired
          ? 'Verify with your second factor to use this'
          : 'You do not have access to this',
      );
    }
    return true;
  }
}
