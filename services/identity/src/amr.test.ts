import { describe, expect, it } from 'vitest';
import { combineAmr, isStrong, methodForPath, parseAmr } from './amr.js';

describe('authentication methods', () => {
  it('maps the endpoint that created a session to its method', () => {
    expect(methodForPath('/sign-in/email-otp')).toBe('otp');
    expect(methodForPath('/passkey/verify-authentication')).toBe('passkey');
    expect(methodForPath('/two-factor/verify-totp')).toBe('totp');
    expect(methodForPath('/two-factor/verify-backup-code')).toBe('backup_code');
    expect(methodForPath('/sso/callback/acme')).toBe('sso');
    expect(methodForPath('/get-session')).toBeUndefined();
    expect(methodForPath(undefined)).toBeUndefined();
  });

  it('keeps earlier factors on step-up and ignores unknown values', () => {
    expect(combineAmr('otp', 'totp')).toBe('otp totp');
    expect(combineAmr('otp totp', 'totp')).toBe('otp totp');
    expect(combineAmr(undefined, 'otp')).toBe('otp');
    expect(parseAmr('otp nonsense totp')).toEqual(['otp', 'totp']);
    expect(parseAmr(42)).toEqual([]);
  });

  it('treats only passkeys, authenticator codes and backup codes as strong', () => {
    expect(isStrong(['otp'])).toBe(false);
    expect(isStrong(['sso'])).toBe(false);
    expect(isStrong(['otp', 'totp'])).toBe(true);
    expect(isStrong(['passkey'])).toBe(true);
    expect(isStrong(['backup_code'])).toBe(true);
  });
});
