import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { catchError, throwError, type Observable } from 'rxjs';
import { AppError } from '@bloomonn/contracts';
import type { Logger } from '@bloomonn/observability';

/**
 * Logs unexpected errors before they become a generic INTERNAL status, so the cause is in the logs
 * while callers see only a safe message. Expected errors (AppError) are not logged here.
 */
export class ErrorLoggingInterceptor implements NestInterceptor {
  constructor(private readonly logger: Logger) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (!(error instanceof AppError) || error.code === 'INTERNAL') {
          this.logger.error(
            { err: error, handler: context.getHandler().name },
            'unexpected error in handler',
          );
        }
        return throwError(() => error);
      }),
    );
  }
}
