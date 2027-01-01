import nodemailer from 'nodemailer';
import type { IdentityConfig } from './config.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends transactional email. Implementations must never log message bodies: they carry codes. */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export class EmailDeliveryError extends Error {
  constructor(status: number) {
    super(`Email provider rejected the message (status ${status})`);
    this.name = 'EmailDeliveryError';
  }
}

/** Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export class ResendEmailSender implements EmailSender {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const response = await this.fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: this.from, ...message, to: [message.to] }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new EmailDeliveryError(response.status);
  }
}

/** Plain SMTP, used locally with Mailpit. */
export class SmtpEmailSender implements EmailSender {
  private readonly transport;

  constructor(
    host: string,
    port: number,
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport({ host, port, secure: false, ignoreTLS: true });
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }
}

export function createEmailSender(config: IdentityConfig): EmailSender {
  if (config.EMAIL_TRANSPORT === 'resend') {
    if (!config.RESEND_API_KEY) throw new Error('RESEND_API_KEY is required');
    return new ResendEmailSender(config.RESEND_API_KEY, config.EMAIL_FROM);
  }
  return new SmtpEmailSender(config.SMTP_HOST, config.SMTP_PORT, config.EMAIL_FROM);
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function layout(heading: string, body: string): string {
  return `<!doctype html><html><body style="margin:0;background:#EAEAFF;font-family:system-ui,sans-serif;color:#0B0D47">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;padding:32px">
<tr><td><p style="margin:0 0 4px;font-weight:700;color:#6A00FF">Bloomonn</p>
<h1 style="margin:0 0 16px;font-size:20px">${heading}</h1>${body}
<p style="margin:24px 0 0;font-size:12px;color:#555">People grow here.</p></td></tr></table></td></tr></table></body></html>`;
}

export function signInCodeEmail(to: string, code: string, minutes: number): EmailMessage {
  return {
    to,
    subject: `${code} is your Bloomonn sign-in code`,
    text: `Your Bloomonn sign-in code is ${code}. It expires in ${minutes} minutes. If you did not try to sign in, you can ignore this email.`,
    html: layout(
      'Your sign-in code',
      `<p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:0 0 16px">${escapeHtml(code)}</p>
<p style="margin:0">It expires in ${minutes} minutes. If you did not try to sign in, you can ignore this email.</p>`,
    ),
  };
}

export function invitationEmail(
  to: string,
  organisation: string,
  link: string,
  days: number,
): EmailMessage {
  return {
    to,
    subject: `You're invited to ${organisation} on Bloomonn`,
    text: `You've been invited to join ${organisation} on Bloomonn. Accept within ${days} days: ${link}`,
    html: layout(
      `Join ${escapeHtml(organisation)}`,
      `<p style="margin:0 0 16px">You've been invited to join ${escapeHtml(organisation)} on Bloomonn.</p>
<p style="margin:0 0 16px"><a href="${escapeHtml(link)}" style="background:#6A00FF;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">Accept invitation</a></p>
<p style="margin:0;font-size:13px">The link expires in ${days} days.</p>`,
    ),
  };
}
