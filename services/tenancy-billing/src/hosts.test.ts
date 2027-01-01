import { describe, expect, it } from 'vitest';
import { InvalidHostError, isValidSlug, normaliseHostname, parseHost } from './hosts.js';

const BASE = 'bloomonn.test';

describe('parseHost', () => {
  it('resolves a tenant subdomain, ignoring case, port and trailing dot', () => {
    expect(parseHost('Acme.Bloomonn.Test:443', BASE)).toEqual({ kind: 'subdomain', slug: 'acme' });
    expect(parseHost('acme.bloomonn.test.', BASE)).toEqual({ kind: 'subdomain', slug: 'acme' });
  });

  it('treats the apex, reserved and nested subdomains as platform hosts', () => {
    expect(parseHost('bloomonn.test', BASE)).toEqual({ kind: 'platform' });
    expect(parseHost('www.bloomonn.test', BASE)).toEqual({ kind: 'platform' });
    expect(parseHost('api.bloomonn.test', BASE)).toEqual({ kind: 'platform' });
    expect(parseHost('a.acme.bloomonn.test', BASE)).toEqual({ kind: 'platform' });
  });

  it('treats any other host as a custom domain', () => {
    expect(parseHost('HR.Example.com', BASE)).toEqual({
      kind: 'custom',
      hostname: 'hr.example.com',
    });
    // A look-alike that merely ends with the platform name is not a subdomain of it.
    expect(parseHost('evilbloomonn.test', BASE)).toEqual({
      kind: 'custom',
      hostname: 'evilbloomonn.test',
    });
  });

  it('rejects hosts that are not DNS names', () => {
    for (const host of [
      '',
      'localhost',
      '127.0.0.1',
      '[::1]:443',
      'acme.bloomonn.test:http',
      'acme_corp.bloomonn.test',
      '-acme.bloomonn.test',
      'acme..bloomonn.test',
      'ac me.bloomonn.test',
      'émigré.example.com',
      `${'a'.repeat(64)}.example.com`,
    ]) {
      expect(() => normaliseHostname(host), host).toThrow(InvalidHostError);
    }
  });

  it('accepts punycode', () => {
    expect(normaliseHostname('xn--migr-9ra.example.com')).toBe('xn--migr-9ra.example.com');
  });
});

describe('isValidSlug', () => {
  it('accepts DNS labels and refuses reserved names', () => {
    expect(isValidSlug('acme')).toBe(true);
    expect(isValidSlug('acme-india-2')).toBe(true);
    expect(isValidSlug('www')).toBe(false);
    expect(isValidSlug('Acme')).toBe(false);
    expect(isValidSlug('acme-')).toBe(false);
  });
});
