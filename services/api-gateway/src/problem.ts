import type { FastifyReply } from 'fastify';
import { AppError, toProblemDetails, type ErrorCode } from '@bloomonn/contracts';

export function sendProblem(
  reply: FastifyReply,
  error: unknown,
  correlationId: string,
): FastifyReply {
  const problem = toProblemDetails(error, correlationId);
  return reply.code(problem.status).type('application/problem+json').send(problem);
}

export function problem(code: ErrorCode, message: string, field?: string): AppError {
  return new AppError(code, message, {
    ...(field ? { fieldViolations: [{ field, reason: 'invalid', description: message }] } : {}),
  });
}
