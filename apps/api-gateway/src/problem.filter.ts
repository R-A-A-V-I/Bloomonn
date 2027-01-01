import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError, type ErrorCode } from '@bloomonn/contracts';
import type { Logger } from '@bloomonn/observability';
import { sendProblem } from './problem.js';

const BY_HTTP_STATUS: Record<number, ErrorCode> = {
  400: 'INVALID_ARGUMENT',
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  405: 'NOT_FOUND',
  413: 'INVALID_ARGUMENT',
  415: 'INVALID_ARGUMENT',
  429: 'RATE_LIMITED',
};

/** Every error leaves as RFC 9457 problem JSON with the correlation ID; internals are never shown. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  constructor(private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const correlationId = request.gateway?.correlationId ?? 'unknown';
    let error: unknown = exception;
    if (exception instanceof HttpException) {
      const code = BY_HTTP_STATUS[exception.getStatus()];
      error = code
        ? new AppError(code, code === 'NOT_FOUND' ? 'Not found' : exception.message)
        : exception;
    }
    if (!(error instanceof AppError) || error.code === 'INTERNAL') {
      this.logger.error(
        { err: exception, correlationId, method: request.method, route: request.routeOptions?.url },
        'request failed',
      );
    }
    void sendProblem(reply, error, correlationId);
  }
}
