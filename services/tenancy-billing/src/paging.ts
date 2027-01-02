import { AppError } from '@bloomonn/contracts';

/**
 * Keyset positions as opaque tokens. They need no signature: a token only says where to continue,
 * and what it can reach is decided by row-level security or the operator check, never by the token.
 */
export interface Position {
  at: string;
  id: string;
}

const TOKEN =
  /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::\d{2})?))\|([0-9a-f-]{36})$/;

/** `at` is an ISO time or PostgreSQL's own text form, which keeps microseconds. */
export function encodePosition(at: string, id: string): string {
  return Buffer.from(`${at}|${id}`).toString('base64url');
}

export function decodePosition(token: string): Position | undefined {
  if (!token) return undefined;
  const match = TOKEN.exec(Buffer.from(token, 'base64url').toString('utf8'));
  if (!match?.[1] || !match[2]) {
    throw new AppError('INVALID_ARGUMENT', 'page_token is not valid', {
      fieldViolations: [
        { field: 'page_token', reason: 'invalid', description: 'Use a token from this list.' },
      ],
    });
  }
  return { at: match[1], id: match[2] };
}
