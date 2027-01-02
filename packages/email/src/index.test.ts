import { describe, expect, it } from 'vitest';
import { assertEmailConfig, emailButton, emailLayout, type EmailConfig } from './index.js';

const config = (over: Partial<EmailConfig> & { NODE_ENV: string }) => ({
  EMAIL_TRANSPORT: 'smtp' as const,
  EMAIL_FROM: 'Bloomonn <no-reply@example.test>',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: 1025,
  ...over,
});

describe('email settings', () => {
  it('requires Resend with a key in production', () => {
    expect(() => assertEmailConfig(config({ NODE_ENV: 'development' }))).not.toThrow();
    expect(() => assertEmailConfig(config({ NODE_ENV: 'production' }))).toThrow(/Resend/);
    expect(() =>
      assertEmailConfig(config({ NODE_ENV: 'production', EMAIL_TRANSPORT: 'resend' })),
    ).toThrow(/RESEND_API_KEY/);
  });
});

describe('email layout', () => {
  it('escapes button links and labels', () => {
    const html = emailLayout('Hello', emailButton('https://a.example/?a="><b>', '<i>Go</i>'));
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<i>');
  });
});
