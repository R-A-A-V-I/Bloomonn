import { currencyDigits, formatDateTime, formatMoney } from '@bloomonn/i18n';

/** Rupees group as 1,00,000 for everyone; other currencies follow the reader's own language. */
function localeFor(currency: string): string {
  if (currency === 'INR') return 'en-IN';
  return typeof navigator === 'undefined' ? 'en-GB' : navigator.language;
}

export function money(amountMinor: string | bigint, currency: string): string {
  return formatMoney(amountMinor, currency, localeFor(currency));
}

/** Billing days are UTC days, so an invoice reads the same for everyone. */
export function billingDate(instant: string): string {
  const locale = typeof navigator === 'undefined' ? 'en-GB' : navigator.language;
  return formatDateTime(instant, 'UTC', locale, 'date');
}

/**
 * Reads an amount a person typed ("1,999.50") as minor units in text ("199950"), without floating
 * point. Undefined when it is not an amount in this currency.
 */
export function parseAmount(text: string, currency: string): string | undefined {
  const match = /^(\d{1,15})(?:\.(\d*))?$/.exec(text.replace(/[\s,]/g, ''));
  const digits = currencyDigits(currency);
  const fraction = match?.[2] ?? '';
  if (!match?.[1] || fraction.length > digits) return undefined;
  return BigInt(`${match[1]}${fraction.padEnd(digits, '0')}`).toString();
}

/** 1800 basis points → "18%"; 1850 → "18.5%". */
export function percent(basisPoints: number): string {
  const whole = Math.trunc(basisPoints / 100);
  const rest = (basisPoints % 100).toString().padStart(2, '0').replace(/0+$/, '');
  return `${whole}${rest ? `.${rest}` : ''}%`;
}

/** "18" or "18.5" → basis points. */
export function parsePercent(text: string): number | undefined {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match?.[1]) return undefined;
  const value = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return value <= 10_000 ? value : undefined;
}

/** Minor units as an editable amount: "199950" → "1999.50". The reverse of parseAmount. */
export function priceText(amountMinor: string, currency: string): string {
  const digits = currencyDigits(currency);
  if (digits === 0) return amountMinor;
  const padded = amountMinor.padStart(digits + 1, '0');
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}
