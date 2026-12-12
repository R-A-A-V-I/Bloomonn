import { Metadata, status as GrpcStatusCode } from '@grpc/grpc-js';
import { RpcException } from '@nestjs/microservices';
import { AppError, errorCatalogue, toAppError, type ErrorCode } from '@bloomonn/contracts';

const ERROR_CODE_KEY = 'x-error-code';
const FIELD_VIOLATIONS_KEY = 'x-field-violations-bin';

const byGrpcStatus = new Map<number, ErrorCode>(
  (Object.entries(errorCatalogue) as [ErrorCode, (typeof errorCatalogue)[ErrorCode]][])
    .filter(([code]) => code !== 'CONFLICT')
    .map(([code, entry]) => [entry.grpc, code]),
);

/**
 * Converts any error into a gRPC error for the caller. INTERNAL errors keep only a generic message,
 * so stack traces, SQL and personal data never cross a service boundary.
 */
export function toRpcException(error: unknown): RpcException {
  const appError = toAppError(error);
  const metadata = new Metadata();
  metadata.set(ERROR_CODE_KEY, appError.code);
  if (appError.fieldViolations.length > 0) {
    metadata.set(FIELD_VIOLATIONS_KEY, Buffer.from(JSON.stringify(appError.fieldViolations)));
  }
  return new RpcException({
    code: appError.grpcStatus,
    message: appError.code === 'INTERNAL' ? errorCatalogue.INTERNAL.title : appError.message,
    metadata,
  });
}

interface GrpcCallError {
  code?: number;
  details?: string;
  metadata?: Metadata;
}

/** Converts an error received from another service back into an AppError. */
export function fromGrpcError(error: unknown): AppError {
  const callError = (typeof error === 'object' && error !== null ? error : {}) as GrpcCallError;
  const declared = callError.metadata?.get(ERROR_CODE_KEY)[0];
  const code: ErrorCode =
    typeof declared === 'string' && declared in errorCatalogue
      ? (declared as ErrorCode)
      : (byGrpcStatus.get(callError.code ?? GrpcStatusCode.UNKNOWN) ?? 'INTERNAL');
  const raw = callError.metadata?.get(FIELD_VIOLATIONS_KEY)[0];
  let fieldViolations: AppError['fieldViolations'] = [];
  if (Buffer.isBuffer(raw)) {
    try {
      const parsed: unknown = JSON.parse(raw.toString('utf8'));
      if (Array.isArray(parsed)) fieldViolations = parsed as AppError['fieldViolations'];
    } catch {
      fieldViolations = [];
    }
  }
  return new AppError(code, callError.details || errorCatalogue[code].title, {
    fieldViolations,
    cause: error,
  });
}
