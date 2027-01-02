import { api } from './api';

/** Better Auth's own view of the session (works on any address, with or without an organisation). */
export interface AuthSession {
  user: { id: string; email: string; name: string; twoFactorEnabled?: boolean | null };
  session: { id: string; expiresAt: string; amr?: string };
}

export async function getAuthSession(): Promise<AuthSession | null> {
  return api<AuthSession | null>('/v1/auth/get-session');
}
