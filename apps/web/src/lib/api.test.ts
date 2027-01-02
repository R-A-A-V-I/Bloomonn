import { describe, expect, it } from 'vitest';
import { can, type Me } from './api';

describe('can', () => {
  it('checks effective grants', () => {
    const me = { grants: [{ permission: 'audit:read', scope: 'tenant' }] } as unknown as Me;
    expect(can(me, 'audit:read')).toBe(true);
    expect(can(me, 'member:invite')).toBe(false);
    expect(can(undefined, 'audit:read')).toBe(false);
  });
});
