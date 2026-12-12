import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { Metadata } from '@grpc/grpc-js';
import { Observable, catchError, throwError } from 'rxjs';
import { AppError } from '@bloomonn/contracts';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { toRpcException } from './errors.js';
import { metadataToContext } from './metadata.js';

/**
 * Server-side interceptor for every gRPC handler. It validates the tenant context carried in
 * metadata and runs the handler inside it, so database, cache, storage and events are scoped.
 * Calls without valid context are rejected with UNAUTHENTICATED. Errors become safe gRPC errors.
 *
 * Methods listed in `contextFreeMethods` (for example the tenant registry's host lookup used by the
 * gateway before a tenant is known) run without tenant context.
 */
export class TenantContextInterceptor implements NestInterceptor {
  private readonly contextFree: ReadonlySet<string>;

  constructor(options: { contextFreeMethods?: readonly string[] } = {}) {
    this.contextFree = new Set(options.contextFreeMethods ?? []);
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'rpc') return next.handle();
    const handle = () =>
      next.handle().pipe(catchError((error: unknown) => throwError(() => toRpcException(error))));
    if (this.contextFree.has(context.getHandler().name)) return handle();

    const metadata = context.switchToRpc().getContext<unknown>();
    if (!(metadata instanceof Metadata)) {
      return throwError(() =>
        toRpcException(new AppError('UNAUTHENTICATED', 'Missing call metadata')),
      );
    }
    let tenantContext;
    try {
      tenantContext = metadataToContext(metadata);
    } catch {
      return throwError(() =>
        toRpcException(new AppError('UNAUTHENTICATED', 'Missing or invalid tenant context')),
      );
    }
    return new Observable((subscriber) =>
      runWithTenantContext(tenantContext, () => handle().subscribe(subscriber)),
    );
  }
}
