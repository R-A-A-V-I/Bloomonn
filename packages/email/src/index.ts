import nodemailer from 'nodemailer';
import { z } from 'zod';

/** Settings for services that send email. Spread into `defineServiceEnv`. */
export const emailEnvShape = {
  EMAIL_TRANSPORT: z.enum(['resend', 'smtp']).default('smtp'),
  /** Sender, for example `Bloomonn <no-reply@mail.bloomonn.com>`. */
  EMAIL_FROM: z.string().min(3),
  RESEND_API_KEY: z.string().min(1).optional(),
  /** Local Mailpit only. */
  SMTP_HOST: z.string().default('127.0.0.1'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
} as const;

export type EmailConfig = z.infer<z.ZodObject<typeof emailEnvShape>>;

/** Production rules that depend on several settings at once. */
export function assertEmailConfig(config: EmailConfig & { NODE_ENV: string }): void {
  if (config.EMAIL_TRANSPORT === 'resend' && !config.RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY is required when EMAIL_TRANSPORT=resend');
  }
  if (config.NODE_ENV === 'production' && config.EMAIL_TRANSPORT !== 'resend') {
    throw new Error('Production sends email through Resend (EMAIL_TRANSPORT=resend)');
  }
}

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

export function createEmailSender(config: EmailConfig): EmailSender {
  if (config.EMAIL_TRANSPORT === 'resend') {
    if (!config.RESEND_API_KEY) throw new Error('RESEND_API_KEY is required');
    return new ResendEmailSender(config.RESEND_API_KEY, config.EMAIL_FROM);
  }
  return new SmtpEmailSender(config.SMTP_HOST, config.SMTP_PORT, config.EMAIL_FROM);
}

export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The branded frame. `heading` and `body` are HTML: escape anything that came from a person. */
export function emailLayout(heading: string, body: string): string {
  return `<!doctype html><html><body style="margin:0;background:#EAEAFF;font-family:system-ui,sans-serif;color:#0B0D47">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;padding:32px">
<tr><td><p style="margin:0 0 4px;font-weight:700;color:#6A00FF">Bloomonn</p>
<h1 style="margin:0 0 16px;font-size:20px">${heading}</h1>${body}
<p style="margin:24px 0 0;font-size:12px;color:#555">People grow here.</p></td></tr></table></td></tr></table></body></html>`;
}

/** The one call-to-action link in an email. */
export function emailButton(href: string, label: string): string {
  return `<p style="margin:0 0 16px"><a href="${escapeHtml(href)}" style="background:#6A00FF;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">${escapeHtml(label)}</a></p>`;
}
