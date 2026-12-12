/**
 * The shared error catalogue. Every service raises AppError; the gRPC layer and the gateway map it
 * to a gRPC status or an RFC 9457 problem response. Messages must be safe to show a caller:
 * no personal data, secrets, SQL or stack traces.
 */

/** gRPC status codes, from the gRPC specification. */
export const GrpcStatus = {
  INVALID_ARGUMENT: 3,
  DEADLINE_EXCEEDED: 4,
  NOT_FOUND: 5,
  ALREADY_EXISTS: 6,
  PERMISSION_DENIED: 7,
  RESOURCE_EXHAUSTED: 8,
  FAILED_PRECONDITION: 9,
  ABORTED: 10,
  INTERNAL: 13,
  UNAVAILABLE: 14,
  UNAUTHENTICATED: 16,
} as const;

export const errorCatalogue = {
  INVALID_ARGUMENT: { grpc: GrpcStatus.INVALID_ARGUMENT, http: 400, title: 'Invalid request' },
  UNAUTHENTICATED: { grpc: GrpcStatus.UNAUTHENTICATED, http: 401, title: 'Sign-in required' },
  PERMISSION_DENIED: { grpc: GrpcStatus.PERMISSION_DENIED, http: 403, title: 'Not allowed' },
  /** Also used for records in another tenant, so callers cannot learn they exist. */
  NOT_FOUND: { grpc: GrpcStatus.NOT_FOUND, http: 404, title: 'Not found' },
  ALREADY_EXISTS: { grpc: GrpcStatus.ALREADY_EXISTS, http: 409, title: 'Already exists' },
  CONFLICT: { grpc: GrpcStatus.ABORTED, http: 409, title: 'Changed by someone else' },
  FAILED_PRECONDITION: {
    grpc: GrpcStatus.FAILED_PRECONDITION,
    http: 422,
    title: 'Cannot be done in the current state',
  },
  RATE_LIMITED: { grpc: GrpcStatus.RESOURCE_EXHAUSTED, http: 429, title: 'Too many requests' },
  DEADLINE_EXCEEDED: { grpc: GrpcStatus.DEADLINE_EXCEEDED, http: 504, title: 'Timed out' },
  UNAVAILABLE: { grpc: GrpcStatus.UNAVAILABLE, http: 503, title: 'Temporarily unavailable' },
  INTERNAL: { grpc: GrpcStatus.INTERNAL, http: 500, title: 'Something went wrong' },
} as const;

export type ErrorCode = keyof typeof errorCatalogue;

export interface FieldViolation {
  readonly field: string;
  readonly reason: string;
  readonly description: string;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly fieldViolations: readonly FieldViolation[];

  constructor(
    code: ErrorCode,
    message: string,
    options: { fieldViolations?: readonly FieldViolation[]; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.fieldViolations = options.fieldViolations ?? [];
  }

  get grpcStatus(): number {
    return errorCatalogue[this.code].grpc;
  }

  get httpStatus(): number {
    return errorCatalogue[this.code].http;
  }
}

/** Converts any thrown value into an AppError. Unknown errors become INTERNAL with a generic message. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  return new AppError('INTERNAL', errorCatalogue.INTERNAL.title, { cause: error });
}

export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly code: ErrorCode;
  readonly correlationId: string;
  readonly fieldViolations?: readonly FieldViolation[];
}

/** RFC 9457 problem details for the REST gateway. INTERNAL never exposes the original message. */
export function toProblemDetails(error: unknown, correlationId: string): ProblemDetails {
  const appError = toAppError(error);
  const entry = errorCatalogue[appError.code];
  return {
    type: `https://errors.bloomonn.com/${appError.code.toLowerCase().replaceAll('_', '-')}`,
    title: entry.title,
    status: entry.http,
    detail: appError.code === 'INTERNAL' ? entry.title : appError.message,
    code: appError.code,
    correlationId,
    ...(appError.fieldViolations.length > 0 ? { fieldViolations: appError.fieldViolations } : {}),
  };
}
