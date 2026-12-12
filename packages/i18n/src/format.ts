/**
 * Money and date formatting. Money arrives as integer minor units (Architecture.md), never floats.
 */

/** Minor-unit digits for a currency per ISO 4217 as the runtime knows it (INR 2, JPY 0, KWD 3). */
export function currencyDigits(currency: string): number {
  return (
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}

/** Converts integer minor units to an exact decimal string: ("123450", "INR") → "1234.50". */
export function minorToDecimalString(
  amountMinor: bigint | string | number,
  currency: string,
): string {
  const value = BigInt(amountMinor);
  const digits = currencyDigits(currency);
  const negative = value < 0n;
  const absolute = (negative ? -value : value).toString().padStart(digits + 1, '0');
  const whole = absolute.slice(0, absolute.length - digits) || '0';
  const fraction = digits > 0 ? `.${absolute.slice(absolute.length - digits)}` : '';
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

/** Formats money for display, for example ("12345000", "INR", "en-IN") → "₹1,23,450.00". */
export function formatMoney(
  amountMinor: bigint | string | number,
  currency: string,
  locale: string,
): string {
  const decimal = minorToDecimalString(amountMinor, currency);
  // Intl.NumberFormat accepts decimal strings, so no precision is lost on large amounts.
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(
    decimal as unknown as number,
  );
}

/**
 * Formats an instant in a business time zone. Dates are stored in UTC and shown in the time zone of
 * the legal entity, branch or person (Architecture.md).
 */
export function formatDateTime(
  instant: Date | string,
  timeZone: string,
  locale: string,
  style: 'date' | 'datetime' = 'datetime',
): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  if (Number.isNaN(date.getTime())) throw new Error('Invalid date');
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: 'medium',
    ...(style === 'datetime' ? { timeStyle: 'short' } : {}),
  }).format(date);
}

/** Formats a calendar date (YYYY-MM-DD, no time zone), such as a date of joining or a holiday. */
export function formatCalendarDate(isoDate: string, locale: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) throw new Error('Expected YYYY-MM-DD');
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium' }).format(
    new Date(`${isoDate}T00:00:00Z`),
  );
}
