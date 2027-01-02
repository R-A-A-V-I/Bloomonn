import { describe, expect, it } from 'vitest';
import { EmailDeliveryError, ResendEmailSender } from '@bloomonn/email';
import { invitationEmail, ownerWelcomeEmail, signInCodeEmail } from './email.js';

describe('email', () => {
  it('sends through the Resend API with the key as a bearer token', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{"id":"x"}', { status: 200 });
    }) as unknown as typeof fetch;
    const sender = new ResendEmailSender(
      're_test_key',
      'Bloomonn <no-reply@example.test>',
      fakeFetch,
    );
    await sender.send(signInCodeEmail('a@example.test', '123456', 5));
    expect(calls[0]?.url).toBe('https://api.resend.com/emails');
    expect((calls[0]?.init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer re_test_key',
    );
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({
      from: 'Bloomonn <no-reply@example.test>',
      to: ['a@example.test'],
      subject: '123456 is your Bloomonn sign-in code',
    });
  });

  it('reports a rejected message without exposing its content', async () => {
    const fakeFetch = (async () => new Response('bad', { status: 422 })) as unknown as typeof fetch;
    const sender = new ResendEmailSender('k', 'f', fakeFetch);
    const error = await sender
      .send(signInCodeEmail('a@example.test', '654321', 5))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailDeliveryError);
    expect(String(error)).not.toContain('654321');
  });

  it('escapes organisation names in HTML', () => {
    const message = invitationEmail(
      'a@example.test',
      '<script>x</script>',
      'https://a.example/i?token=t',
      7,
    );
    expect(message.html).not.toContain('<script>');
    expect(message.html).toContain('&#60;script&#62;');
  });

  it('welcomes an owner with the sign-in address', () => {
    const message = ownerWelcomeEmail('a@example.test', 'A & B', 'https://ab.example/');
    expect(message.subject).toBe('A & B is ready on Bloomonn');
    expect(message.html).toContain('A &#38; B is ready');
    expect(message.text).toContain('https://ab.example/');
  });
});
