/**
 * Billing arithmetic. Integer minor units in BigInt only: no floating point, and every rounding is
 * half up and happens once per amount.
 */
const DAY_MS = 86_400_000;

export type Interval = 'month' | 'year';

/** amount × numerator ÷ denominator, rounded half up. Amounts here are never negative. */
export function mulDiv(amount: bigint, numerator: bigint, denominator: bigint): bigint {
  if (amount < 0n || numerator < 0n || denominator <= 0n) throw new Error('mulDiv out of range');
  return (amount * numerator * 2n + denominator) / (denominator * 2n);
}

/** Tax on a subtotal. `rateBp` is in basis points: 1800 is 18.00%. */
export function taxOn(subtotal: bigint, rateBp: number): bigint {
  return mulDiv(subtotal, BigInt(rateBp), 10_000n);
}

export function withTax(subtotal: bigint, rateBp: number): bigint {
  return subtotal + taxOn(subtotal, rateBp);
}

/**
 * The same day and time `months` later in UTC, or the last day of that month when it is shorter.
 * Always count from the original anchor: 31 January gives 28 February, then 31 March.
 */
export function addMonths(anchor: Date, months: number): Date {
  const target = new Date(anchor);
  const day = anchor.getUTCDate();
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target;
}

export function periodAt(
  anchor: Date,
  interval: Interval,
  index: number,
): { start: Date; end: Date } {
  const months = interval === 'month' ? 1 : 12;
  return { start: addMonths(anchor, index * months), end: addMonths(anchor, (index + 1) * months) };
}

/** Whole days left in the period, counting a started day as a full one, and the period's length. */
export function daysLeft(now: Date, start: Date, end: Date): { left: number; total: number } {
  const total = Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS));
  const left = Math.ceil((end.getTime() - now.getTime()) / DAY_MS);
  return { left: Math.min(total, Math.max(0, left)), total };
}

export interface Terms {
  planKey: string;
  interval: Interval;
  seats: number;
  unitAmount: bigint;
}

export interface CurrentTerms extends Terms {
  status: 'trialing' | 'active' | 'past_due' | 'canceled';
  periodStart: Date;
  periodEnd: Date;
}

export type ChangeOutcome =
  /** Starts a fresh period with a full invoice (coming back after cancellation). */
  | { kind: 'restart'; amount: bigint }
  /** Applies at once. `amount` is the prorated difference before tax, possibly zero. */
  | { kind: 'now'; amount: bigint; left: number; total: number }
  /** Waits for renewal, so nobody is owed a refund. */
  | { kind: 'renewal' };

export const termsTotal = (terms: Terms) => terms.unitAmount * BigInt(terms.seats);

/**
 * When a change takes effect and what it costs now. During a trial everything is free to change.
 * After that, a higher total applies now and is charged for the days left; a lower total or a
 * different interval waits for renewal.
 */
export function decideChange(current: CurrentTerms, next: Terms, now: Date): ChangeOutcome {
  if (current.status === 'canceled') return { kind: 'restart', amount: termsTotal(next) };
  const { left, total } = daysLeft(now, current.periodStart, current.periodEnd);
  if (current.status === 'trialing') return { kind: 'now', amount: 0n, left, total };
  const difference = termsTotal(next) - termsTotal(current);
  if (current.interval !== next.interval || difference < 0n) return { kind: 'renewal' };
  return { kind: 'now', amount: mulDiv(difference, BigInt(left), BigInt(total)), left, total };
}
