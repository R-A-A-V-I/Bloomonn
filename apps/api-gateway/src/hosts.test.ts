import { describe, expect, it } from 'vitest';
import { classifyHost, normaliseHost, rateLimitSubject } from './hosts.js';

describe('normaliseHost', () => {
  it('lower-cases and drops the port and trailing dot', () => {
    expect(normaliseHost('Acme.Bloomonn.com:443')).toBe('acme.bloomonn.com');
    expect(normaliseHost('acme.bloomonn.com.')).toBe('acme.bloomonn.com');
  });

  it('refuses anything that is not a DNS name', () => {
    for (const bad of [
      undefined,
      '',
      'localhost',
      '127.0.0.1',
      '[::1]:80',
      'a..b.com',
      'user@acme.com',
      '-a.com',
      `${'a'.repeat(64)}.com`,
    ]) {
      expect(normaliseHost(bad)).toBeUndefined();
    }
  });
});

describe('classifyHost', () => {
  it('treats only the bare base domain as the platform host', () => {
    expect(classifyHost('bloomonn.com', 'bloomonn.com')).toEqual({ kind: 'platform' });
    expect(classifyHost('acme.bloomonn.com', 'bloomonn.com')).toEqual({
      kind: 'tenant',
      host: 'acme.bloomonn.com',
    });
    expect(classifyHost('hr.acme.com', 'bloomonn.com')).toEqual({
      kind: 'tenant',
      host: 'hr.acme.com',
    });
  });
});

describe('the console address', () => {
  it('is its own kind, never a tenant', () => {
    expect(classifyHost('console.bloomonn.com', 'bloomonn.com')).toEqual({ kind: 'console' });
    for (const host of ['console.acme.com', 'a.console.bloomonn.com', 'xconsole.bloomonn.com']) {
      expect(classifyHost(host, 'bloomonn.com'), host).toEqual({ kind: 'tenant', host });
    }
  });
});

describe('rateLimitSubject', () => {
  it('keeps IPv4 addresses and groups IPv6 by /64', () => {
    expect(rateLimitSubject('203.0.113.9')).toBe('203.0.113.9');
    expect(rateLimitSubject('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(rateLimitSubject('2001:db8:1:2::7')).toBe('2001:db8:1:2::/64');
    expect(rateLimitSubject('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(rateLimitSubject('2001:0db8:0001:0002::1')).toBe('2001:db8:1:2::/64');
  });
});
