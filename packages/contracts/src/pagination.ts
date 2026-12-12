import { createHmac, timingSafeEqual } from 'node:crypto';
import { getTenantContext } from '@bloomonn/tenant-context';
import { AppError } from './errors.js';

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

/** Clamps a requested page size. Zero or missing means the default. */
export function normalisePageSize(requested: number | undefined): number {
  if (requested === undefined || requested === 0) return DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(requested) || requested < 0) {
    throw new AppError('INVALID_ARGUMENT', 'page_size must be a positive whole number', {
      fieldViolations: [
        { field: 'page_size', reason: 'invalid', description: 'Must be a positive whole number.' },
      ],
    });
  }
  return Math.min(requested, MAX_PAGE_SIZE);
}

/**
 * Opaque, signed page cursors. A cursor is bound to the tenant and to the list it came from, so it
 * cannot be tampered with, replayed in another tenant, or reused on a different list.
 */
export class PageCursorCodec {
  constructor(private readonly secret: Buffer) {
    if (secret.length < 32) {
      throw new Error('Page cursor secret must be at least 32 bytes');
    }
  }

  encode(listName: string, position: Record<string, string | number>): string {
    const { tenantId } = getTenantContext();
    const body = Buffer.from(JSON.stringify({ l: listName, t: tenantId, p: position })).toString(
      'base64url',
    );
    return `${body}.${this.sign(body)}`;
  }

  decode(listName: string, token: string): Record<string, string | number> {
    const invalid = () =>
      new AppError('INVALID_ARGUMENT', 'page_token is not valid for this list', {
        fieldViolations: [
          { field: 'page_token', reason: 'invalid', description: 'Use a token from this list.' },
        ],
      });
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra !== undefined) throw invalid();
    const expected = Buffer.from(this.sign(body));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw invalid();
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      throw invalid();
    }
    const { tenantId } = getTenantContext();
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as { l?: unknown }).l !== listName ||
      (parsed as { t?: unknown }).t !== tenantId ||
      typeof (parsed as { p?: unknown }).p !== 'object'
    ) {
      throw invalid();
    }
    return (parsed as { p: Record<string, string | number> }).p;
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }
}
