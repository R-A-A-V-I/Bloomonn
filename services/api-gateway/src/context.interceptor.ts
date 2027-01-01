import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Observable } from 'rxjs';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { GATEWAY_ACTOR } from './guard.js';
import './state.js';

/**
 * Runs the handler in the tenant context the guard established: the signed-in user as actor, or
 * the gateway itself on public routes. Every upstream call made by the handler carries it.
 */
@Injectable()
export class TenantContextHttpInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const state = context.switchToHttp().getRequest<FastifyRequest>().gateway;
    const tenant = state.tenant;
    if (!tenant) return next.handle();
    const userId = state.principal?.user?.userId;
    const tenantContext = {
      tenantId: tenant.tenantId,
      cellId: tenant.cellId,
      actor: userId ? { type: 'user' as const, id: userId } : GATEWAY_ACTOR,
      correlationId: state.correlationId,
    };
    return new Observable((subscriber) =>
      runWithTenantContext(tenantContext, () => next.handle().subscribe(subscriber)),
    );
  }
}
