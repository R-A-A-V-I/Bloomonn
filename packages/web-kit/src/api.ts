/**
 * The only way the web apps reach the backend: the gateway's REST /v1, same origin by default.
 * Errors arrive as RFC 9457 problem details and become ApiError.
 */
export interface FieldViolation {
  field: string;
  reason: string;
  description: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly correlationId: string | undefined,
    readonly fieldViolations: FieldViolation[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Empty means same origin. The desktop app sets it to the organisation's address. */
const API_ORIGIN = process.env.NEXT_PUBLIC_API_ORIGIN ?? '';

export async function api<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}${path}`, {
      method: options.method ?? 'GET',
      credentials: 'include',
      headers: {
        accept: 'application/json',
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(
      0,
      'NETWORK',
      'Bloomonn could not be reached. Check your connection.',
      undefined,
    );
  }
  const text = await response.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    const problem = (data ?? {}) as Partial<{
      code: string;
      detail: string;
      message: string;
      correlationId: string;
      fieldViolations: FieldViolation[];
    }>;
    throw new ApiError(
      response.status,
      problem.code ?? String(response.status),
      problem.detail ?? problem.message ?? 'Something went wrong.',
      problem.correlationId ?? response.headers.get('x-correlation-id') ?? undefined,
      problem.fieldViolations ?? [],
    );
  }
  return data as T;
}

/** Only same-site relative paths, so a crafted ?next= cannot send people elsewhere. */
export function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\'))
    return '/';
  return value;
}
