import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '@bloomonn/contracts';

/** What billing needs from a payment provider. Stripe is first; Razorpay follows the same shape. */
export interface PaymentProvider {
  readonly name: 'stripe';
  /** Opens a hosted payment page for one invoice. */
  createCheckout(input: CheckoutInput): Promise<CheckoutPage>;
  /** Closes a payment page. False when it cannot be closed because it was already used. */
  expireCheckout(sessionId: string): Promise<boolean>;
  /** Checks the signature and returns the payment, or undefined for events that are not one. */
  parseWebhook(payload: Buffer, signature: string, now: Date): ProviderPayment | undefined;
}

export interface CheckoutInput {
  tenantId: string;
  invoiceId: string;
  invoiceNumber: string;
  currency: string;
  amountMinor: bigint;
  email: string;
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutPage {
  sessionId: string;
  url: string;
  expiresAt: Date;
}

export interface ProviderPayment {
  tenantId: string;
  invoiceId: string;
  reference: string;
  currency: string;
  amountMinor: bigint;
  receivedAt: Date;
}

/** Pinned, so a change of the account's default version cannot change what we receive. */
const API_VERSION = '2026-12-16.endive';
const SIGNATURE_TOLERANCE_SECONDS = 300;

const sessionSchema = z.object({
  id: z.string().min(1),
  url: z.url({ protocol: /^https?$/ }),
  expires_at: z.number().int(),
});

const eventSchema = z.object({
  type: z.string(),
  created: z.number().int(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

const paidSessionSchema = z.object({
  id: z.string().min(1),
  payment_status: z.string(),
  payment_intent: z.string().min(1).nullish(),
  amount_total: z.number().int().positive(),
  currency: z.string().length(3),
  metadata: z.object({ bloomonn_tenant_id: z.uuid(), bloomonn_invoice_id: z.uuid() }),
});

export class StripeProvider implements PaymentProvider {
  readonly name = 'stripe' as const;

  constructor(
    private readonly secretKey: string,
    private readonly webhookSecret: string,
    private readonly apiBase = 'https://api.stripe.com',
  ) {}

  async createCheckout(input: CheckoutInput): Promise<CheckoutPage> {
    const reply = await this.post('/v1/checkout/sessions', {
      mode: 'payment',
      client_reference_id: input.invoiceId,
      customer_email: input.email,
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': input.currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': input.amountMinor.toString(),
      'line_items[0][price_data][product_data][name]': `Invoice ${input.invoiceNumber}`,
      'metadata[bloomonn_tenant_id]': input.tenantId,
      'metadata[bloomonn_invoice_id]': input.invoiceId,
      'payment_intent_data[description]': `Invoice ${input.invoiceNumber}`,
      // The customer pays the invoice's own currency and amount, never a converted one.
      'adaptive_pricing[enabled]': 'false',
    });
    if (!reply.ok) throw new AppError('UNAVAILABLE', 'The payment page could not be opened');
    const session = sessionSchema.parse(reply.body);
    return {
      sessionId: session.id,
      url: session.url,
      expiresAt: new Date(session.expires_at * 1000),
    };
  }

  async expireCheckout(sessionId: string): Promise<boolean> {
    const reply = await this.post(
      `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
      {},
    );
    if (reply.ok) return true;
    // Stripe answers 400 when the session is no longer open.
    if (reply.status === 400) return false;
    throw new AppError('UNAVAILABLE', 'The payment provider did not answer. Try again.');
  }

  parseWebhook(payload: Buffer, signature: string, now: Date): ProviderPayment | undefined {
    if (!this.signatureValid(payload, signature, now)) {
      throw new AppError('UNAUTHENTICATED', 'The webhook signature is not valid');
    }
    let json: unknown;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch {
      throw new AppError('INVALID_ARGUMENT', 'The webhook body is not JSON');
    }
    const event = eventSchema.safeParse(json);
    if (!event.success) throw new AppError('INVALID_ARGUMENT', 'The webhook body is not an event');
    const { type, created, data } = event.data;
    if (
      type !== 'checkout.session.completed' &&
      type !== 'checkout.session.async_payment_succeeded'
    ) {
      return undefined;
    }
    // Sessions opened by other products on the same account carry no Bloomonn metadata.
    const session = paidSessionSchema.safeParse(data.object);
    // Bank debits complete first as "unpaid"; the async event follows when the money arrives.
    if (!session.success || session.data.payment_status !== 'paid') return undefined;
    return {
      tenantId: session.data.metadata.bloomonn_tenant_id,
      invoiceId: session.data.metadata.bloomonn_invoice_id,
      reference: session.data.payment_intent ?? session.data.id,
      currency: session.data.currency.toUpperCase(),
      amountMinor: BigInt(session.data.amount_total),
      receivedAt: new Date(created * 1000),
    };
  }

  /** https://docs.stripe.com/webhooks: HMAC-SHA256 over `<timestamp>.<body>`, five minutes' tolerance. */
  private signatureValid(payload: Buffer, header: string, now: Date): boolean {
    const parts = header.split(',').map((part) => part.trim().split('='));
    const timestamp = parts.find(([key]) => key === 't')?.[1] ?? '';
    if (!/^\d{1,12}$/.test(timestamp)) return false;
    if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) {
      return false;
    }
    const expected = createHmac('sha256', this.webhookSecret)
      .update(`${timestamp}.`)
      .update(payload)
      .digest();
    // Several v1 values are sent while a secret is being rotated.
    return parts
      .filter(([key, value]) => key === 'v1' && /^[0-9a-f]{64}$/.test(value ?? ''))
      .some(([, value]) => timingSafeEqual(Buffer.from(value ?? '', 'hex'), expected));
  }

  private async post(path: string, form: Record<string, string>) {
    let response: Response;
    try {
      response = await fetch(`${this.apiBase}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.secretKey}`,
          'stripe-version': API_VERSION,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new AppError('UNAVAILABLE', 'The payment provider did not answer. Try again.', {
        cause: error,
      });
    }
    return {
      ok: response.ok,
      status: response.status,
      body: (await response.json().catch(() => ({}))) as unknown,
    };
  }
}
