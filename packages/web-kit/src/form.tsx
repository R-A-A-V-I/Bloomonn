import { Alert } from '@bloomonn/ui';
import type { ApiError } from './api';

/** What the API said about one field, to show under it. */
export function fieldError(error: ApiError | undefined, field: string): string | undefined {
  return error?.fieldViolations.find((v) => v.field === field || v.field.startsWith(`${field}.`))
    ?.description;
}

/**
 * The error of a whole form. Problems with fields in `shown` already appear beside them, so they
 * are only summarised here; any others are listed, so nothing the API says gets lost.
 */
export function FormError({
  error,
  title,
  shown = [],
}: {
  error: ApiError | undefined;
  title: string;
  shown?: readonly string[];
}) {
  const hidden = (error?.fieldViolations ?? []).filter(
    (v) => !shown.some((field) => v.field === field || v.field.startsWith(`${field}.`)),
  );
  return (
    <div aria-live="polite">
      {error ? (
        <Alert tone="danger" title={title}>
          <p>{error.message}</p>
          {hidden.length > 0 ? (
            <ul className="mt-1 list-disc pl-4">
              {hidden.map((v) => (
                <li key={`${v.field}-${v.description}`}>{v.description}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : null}
    </div>
  );
}
