/**
 * The only way the web app reaches the backend: the gateway's REST /v1, same origin by default.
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
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}${path}`, {
      method: options.method ?? 'GET',
      credentials: 'include',
      headers: {
        accept: 'application/json',
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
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

export interface Grant {
  permission: string;
  scope: 'self' | 'reports' | 'tenant';
}

export interface Me {
  user: { userId: string; email: string; name: string };
  session: { expiresAt: string; mfaSatisfied: boolean; amr: string[] };
  tenant: { tenantId: string; slug: string; displayName: string };
  roleKeys: string[];
  grants: Grant[];
  stepUpRequired: boolean;
}

export interface TenantSummary {
  tenantId: string;
  slug: string;
  displayName: string;
  url: string;
}

export interface AuditEvent {
  seq: number;
  eventId: string;
  eventType: string;
  occurredAt: string;
  recordedAt: string;
  actorType: string;
  actorId: string;
  correlationId: string;
  payload: Record<string, unknown>;
  hash: string;
}

export function can(me: Me | undefined, permission: string): boolean {
  return me?.grants.some((grant) => grant.permission === permission) ?? false;
}

/** Only same-site relative paths, so a crafted ?next= cannot send people elsewhere. */
export function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\'))
    return '/';
  return value;
}
