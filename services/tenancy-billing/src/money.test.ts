import { describe, expect, it } from 'vitest';
import { addMonths, daysLeft, decideChange, mulDiv, periodAt, taxOn, withTax } from './money.js';

const at = (iso: string) => new Date(`${iso}T09:30:00Z`);
const day = (date: Date) => date.toISOString().slice(0, 10);

describe('rounding and tax', () => {
  it('rounds half up, once', () => {
    expect(mulDiv(5n, 1n, 2n)).toBe(3n);
    expect(mulDiv(100n, 1n, 3n)).toBe(33n);
    expect(mulDiv(200n, 1n, 3n)).toBe(67n);
    expect(mulDiv(0n, 7n, 31n)).toBe(0n);
  });

  it('works on basis points and stays exact beyond 2^53', () => {
    expect(taxOn(10_050n, 1800)).toBe(1809n);
    expect(withTax(10_000n, 0)).toBe(10_000n);
    expect(taxOn(9_007_199_254_740_993n, 10_000 / 2)).toBe(4_503_599_627_370_497n);
  });
});

describe('billing periods', () => {
  it('counts from the anchor, so month ends do not drift', () => {
    const anchor = at('2027-01-31');
    expect([0, 1, 2, 3].map((n) => day(addMonths(anchor, n)))).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
    expect(periodAt(anchor, 'month', 1)).toEqual({
      start: at('2027-02-28'),
      end: at('2027-03-31'),
    });
  });

  it('handles leap years and year ends', () => {
    expect(day(periodAt(at('2028-02-29'), 'year', 0).end)).toBe('2029-02-28');
    expect(day(periodAt(at('2028-02-29'), 'year', 3).end)).toBe('2032-02-29');
    expect(day(addMonths(at('2027-12-15'), 1))).toBe('2028-01-15');
  });

  it('counts a started day as a full one and never leaves the period', () => {
    const [start, end] = [at('2027-03-01'), at('2027-04-01')];
    expect(daysLeft(at('2027-03-01'), start, end)).toEqual({ left: 31, total: 31 });
    expect(daysLeft(new Date('2027-03-31T10:00:00Z'), start, end)).toEqual({ left: 1, total: 31 });
    expect(daysLeft(at('2027-05-01'), start, end).left).toBe(0);
    expect(daysLeft(at('2027-02-01'), start, end).left).toBe(31);
  });
});

describe('decideChange', () => {
  const current = {
    planKey: 'growth',
    interval: 'month' as const,
    seats: 10,
    unitAmount: 1000n,
    status: 'active' as const,
    periodStart: at('2027-04-01'),
    periodEnd: at('2027-05-01'),
  };
  const next = { planKey: 'growth', interval: 'month' as const, seats: 10, unitAmount: 1000n };
  const mid = at('2027-04-16');

  it('charges an increase now for the days left', () => {
    expect(decideChange(current, { ...next, seats: 20 }, mid)).toEqual({
      kind: 'now',
      amount: 5000n,
      left: 15,
      total: 30,
    });
  });

  it('applies a same-price change now for free', () => {
    expect(decideChange(current, { ...next, planKey: 'other' }, mid)).toMatchObject({
      kind: 'now',
      amount: 0n,
    });
  });

  it('leaves decreases and interval changes for renewal', () => {
    expect(decideChange(current, { ...next, seats: 9 }, mid)).toEqual({ kind: 'renewal' });
    expect(decideChange(current, { ...next, interval: 'year', unitAmount: 10_000n }, mid)).toEqual({
      kind: 'renewal',
    });
  });

  it('is free during a trial and restarts after cancellation', () => {
    expect(
      decideChange({ ...current, status: 'trialing' }, { ...next, seats: 99 }, mid),
    ).toMatchObject({ kind: 'now', amount: 0n });
    expect(decideChange({ ...current, status: 'canceled' }, { ...next, seats: 3 }, mid)).toEqual({
      kind: 'restart',
      amount: 3000n,
    });
  });
});
