import type { z } from 'zod';
import { AppError } from '@bloomonn/contracts';

/** Parses a body or query with a zod schema; failures become INVALID_ARGUMENT with field details. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;
  throw new AppError('INVALID_ARGUMENT', 'The request is not valid', {
    fieldViolations: result.error.issues.map((issue) => ({
      field: issue.path.join('.') || '(body)',
      reason: issue.code,
      description: issue.message,
    })),
  });
}
