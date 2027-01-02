import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { StripeProvider } from './stripe.js';

const SECRET = 'unit-test-signing-value';
const TENANT = '0b6c1f6e-5d1a-4c7e-9a43-6f1d2b9e7c11';
const INVOICE = '7e2d9c4a-1b3f-4e8d-8c5a-2f6b9d1e3a44';
const now = new Date('2027-03-01T10:00:00Z');
const stripe = new StripeProvider('unit-test-key', SECRET);

function signed(body: unknown, options: { at?: Date; secret?: string } = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  const t = Math.floor((options.at ?? now).getTime() / 1000);
  const v1 = createHmac('sha256', options.secret ?? SECRET)
    .update(`${t}.${payload.toString()}`)
    .digest('hex');
  return { payload, header: `t=${t},v1=${v1},v0=ignored` };
}

const event = (over: Record<string, unknown> = {}, type = 'checkout.session.completed') => ({
  type,
  created: 1_803_895_200,
  data: {
    object: {
      id: 'cs_1',
      payment_status: 'paid',
      payment_intent: 'pi_1',
      amount_total: 11_800,
      currency: 'inr',
      metadata: { bloomonn_tenant_id: TENANT, bloomonn_invoice_id: INVOICE },
      ...over,
    },
  },
});

describe('Stripe webhooks', () => {
  it('reads a paid checkout', () => {
    const { payload, header } = signed(event());
    expect(stripe.parseWebhook(payload, header, now)).toMatchObject({
      tenantId: TENANT,
      invoiceId: INVOICE,
      reference: 'pi_1',
      currency: 'INR',
      amountMinor: 11_800n,
    });
  });

  it('refuses a wrong secret, an old timestamp, a changed body and a missing header', () => {
    const wrong = signed(event(), { secret: 'another' });
    expect(() => stripe.parseWebhook(wrong.payload, wrong.header, now)).toThrow(/signature/);
    const old = signed(event(), { at: new Date(now.getTime() - 301_000) });
    expect(() => stripe.parseWebhook(old.payload, old.header, now)).toThrow(/signature/);
    const good = signed(event());
    const changed = Buffer.from(good.payload.toString().replace('11800', '1'));
    expect(() => stripe.parseWebhook(changed, good.header, now)).toThrow(/signature/);
    expect(() => stripe.parseWebhook(good.payload, '', now)).toThrow(/signature/);
  });

  it('accepts any of several signatures during secret rotation', () => {
    const { payload, header } = signed(event());
    const rotated = header.replace(',v1=', `,v1=${'0'.repeat(64)},v1=`);
    expect(stripe.parseWebhook(payload, rotated, now)).toBeDefined();
  });

  it('ignores unpaid sessions, other events and sessions from other products', () => {
    for (const body of [
      event({ payment_status: 'unpaid' }),
      event({}, 'charge.refunded'),
      event({ metadata: {} }),
    ]) {
      const { payload, header } = signed(body);
      expect(stripe.parseWebhook(payload, header, now)).toBeUndefined();
    }
  });
});
