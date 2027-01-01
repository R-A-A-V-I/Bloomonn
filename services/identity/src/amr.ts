/**
 * Authentication methods (RFC 8176 "amr") recorded on every session, so authorization can tell a
 * one-factor sign-in from a strong one. Better Auth's two-factor plugin only challenges password
 * sign-ins, and Bloomonn is passwordless, so MFA is tracked here instead and enforced by identity
 * when it builds a principal (privileged roles need a strong session).
 */
export type AuthMethod = 'otp' | 'passkey' | 'totp' | 'backup_code' | 'sso';

/**
 * Methods that satisfy the MFA requirement for privileged roles (ADR-0004). SSO is not counted by
 * default: whether a tenant's identity provider enforces MFA is a per-tenant setting for later.
 */
const STRONG: ReadonlySet<AuthMethod> = new Set(['passkey', 'totp', 'backup_code']);

/** The Better Auth endpoint that created a session, mapped to its method. */
export function methodForPath(path: string | undefined): AuthMethod | undefined {
  if (!path) return undefined;
  if (path === '/sign-in/email-otp') return 'otp';
  if (path === '/passkey/verify-authentication') return 'passkey';
  if (path === '/two-factor/verify-totp') return 'totp';
  if (path === '/two-factor/verify-backup-code') return 'backup_code';
  if (path.startsWith('/sso/callback') || path.startsWith('/sso/saml')) return 'sso';
  return undefined;
}

export function parseAmr(value: unknown): AuthMethod[] {
  if (typeof value !== 'string' || value === '') return [];
  return value
    .split(' ')
    .filter((m): m is AuthMethod => ['otp', 'passkey', 'totp', 'backup_code', 'sso'].includes(m));
}

/** Adds `method` to the methods of the session being replaced (step-up keeps earlier factors). */
export function combineAmr(previous: unknown, method: AuthMethod | undefined): string {
  const methods = new Set(parseAmr(previous));
  if (method) methods.add(method);
  return [...methods].sort().join(' ');
}

export function isStrong(amr: readonly AuthMethod[]): boolean {
  return amr.some((method) => STRONG.has(method));
}
