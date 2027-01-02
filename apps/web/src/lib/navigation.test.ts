import { describe, expect, it } from 'vitest';
import type { Me } from './api';
import { NAVIGATION, navigationFor } from './navigation';

const person = (permissions: string[]) =>
  ({ grants: permissions.map((permission) => ({ permission, scope: 'tenant' })) }) as unknown as Me;

describe('navigationFor', () => {
  it('keeps the DesignSystem.md order', () => {
    expect(NAVIGATION.map((s) => s.label)).toEqual([
      'Home',
      'People',
      'Organization',
      'Time & Leave',
      'Payroll',
      'Recruitment',
      'Performance',
      'Learning',
      'Engagement',
      'Operations',
      'Analytics',
      'AI',
      'Automations',
      'Integrations',
      'Settings',
    ]);
  });

  it('shows an employee only what they can use', () => {
    expect(navigationFor(person(['member:read'])).map((s) => s.key)).toEqual(['home']);
  });

  it('shows admin pages to people with the permission', () => {
    const settings = navigationFor(person(['audit:read', 'member:invite'])).find(
      (s) => s.key === 'settings',
    );
    expect(settings?.links.map((l) => l.href)).toEqual([
      '/settings/invitations',
      '/settings/audit',
    ]);
    const owner = navigationFor(person(['billing:read'])).find((s) => s.key === 'settings');
    expect(owner?.links.map((l) => l.href)).toEqual(['/settings/billing']);
    const auditOnly = navigationFor(person(['audit:read'])).find((s) => s.key === 'settings');
    expect(auditOnly?.links.map((l) => l.href)).toEqual(['/settings/audit']);
  });
});
