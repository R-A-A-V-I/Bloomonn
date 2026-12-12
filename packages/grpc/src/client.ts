import { status as GrpcStatusCode } from '@grpc/grpc-js';
import { firstValueFrom, retry, timeout, timer, type Observable } from 'rxjs';
import { AppError } from '@bloomonn/contracts';
import { contextToMetadata } from './metadata.js';
import { fromGrpcError } from './errors.js';

export interface CallOptions {
  /** Required. Every call has a deadline (ADR-0003). */
  deadlineMs: number;
  /**
   * Retries for UNAVAILABLE only, and only when the call is idempotent (reads, or writes carrying an
   * idempotency key). Default 0.
   */
  idempotentRetries?: number;
}

/**
 * Calls another service with tenant context attached, a deadline, safe retries and error mapping.
 *
 *   const tenant = await callService(
 *     (metadata) => registry.getTenant({ tenantId }, metadata),
 *     { deadlineMs: 2000, idempotentRetries: 2 },
 *   );
 */
export async function callService<T>(
  invoke: (metadata: ReturnType<typeof contextToMetadata>) => Observable<T>,
  options: CallOptions,
): Promise<T> {
  if (!Number.isFinite(options.deadlineMs) || options.deadlineMs <= 0) {
    throw new Error('deadlineMs must be a positive number');
  }
  const retries = options.idempotentRetries ?? 0;
  const metadata = contextToMetadata();
  try {
    return await firstValueFrom(
      invoke(metadata).pipe(
        timeout({
          first: options.deadlineMs,
          with: () => {
            throw new AppError('DEADLINE_EXCEEDED', 'The service did not answer in time');
          },
        }),
        retry({
          count: retries,
          delay: (error: unknown, attempt) => {
            const code = (error as { code?: number }).code;
            if (code !== GrpcStatusCode.UNAVAILABLE) throw error;
            return timer(Math.min(100 * 2 ** (attempt - 1), 1_000));
          },
        }),
      ),
    );
  } catch (error) {
    throw error instanceof AppError ? error : fromGrpcError(error);
  }
}
