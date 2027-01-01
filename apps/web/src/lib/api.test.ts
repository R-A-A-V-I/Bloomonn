import { describe, expect, it } from 'vitest';
import { can, safeNext, type Me } from './api';

describe('safeNext', () => {
  it('keeps same-site paths and drops everything else', () => {
    expect(safeNext('/audit?x=1')).toBe('/audit?x=1');
    for (const bad of [
      null,
      '',
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
    ]) {
      expect(safeNext(bad)).toBe('/');
    }
  });
});

describe('can', () => {
  it('checks effective grants', () => {
    const me = { grants: [{ permission: 'audit:read', scope: 'tenant' }] } as unknown as Me;
    expect(can(me, 'audit:read')).toBe(true);
    expect(can(me, 'member:invite')).toBe(false);
    expect(can(undefined, 'audit:read')).toBe(false);
  });
});
