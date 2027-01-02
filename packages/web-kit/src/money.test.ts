import { describe, expect, it } from 'vitest';
import { money, parseAmount, parsePercent, percent, priceText } from './money';

describe('amounts', () => {
  it('groups rupees the Indian way and keeps large amounts exact', () => {
    expect(money('10000000', 'INR')).toBe('₹1,00,000.00');
    expect(money('90071992547409931', 'INR').endsWith('.31')).toBe(true);
  });

  it('reads what people type without floating point', () => {
    expect(parseAmount('1,999.5', 'INR')).toBe('199950');
    expect(parseAmount('1,00,000', 'INR')).toBe('10000000');
    expect(parseAmount('0', 'USD')).toBe('0');
    expect(parseAmount('0.29', 'USD')).toBe('29');
    for (const bad of ['', '-1', '1.999', 'ten', '1e5', '.5']) {
      expect(parseAmount(bad, 'INR'), bad).toBeUndefined();
    }
  });

  it('shows an amount the way it was typed', () => {
    for (const text of ['1999.50', '0.05', '12.00']) {
      expect(priceText(parseAmount(text, 'INR') ?? '', 'INR')).toBe(text);
    }
  });

  it('converts tax rates both ways', () => {
    expect([percent(1800), percent(1850), percent(5), percent(0)]).toEqual([
      '18%',
      '18.5%',
      '0.05%',
      '0%',
    ]);
    expect([parsePercent('18'), parsePercent('18.5'), parsePercent('0.05')]).toEqual([
      1800, 1850, 5,
    ]);
    expect(parsePercent('101')).toBeUndefined();
    expect(parsePercent('18.555')).toBeUndefined();
  });
});
