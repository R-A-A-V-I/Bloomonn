import { describe, expect, it } from 'vitest';
import {
  createTranslator,
  formatCalendarDate,
  formatDateTime,
  formatMoney,
  isRtl,
  minorToDecimalString,
  negotiateLocale,
  textDirection,
  validateCatalogues,
} from './index.js';

describe('locale negotiation and direction', () => {
  const supported = ['en', 'hi', 'ar', 'fr'];
  it('respects quality values and falls back from region to language', () => {
    expect(negotiateLocale('fr-CA,fr;q=0.9,en;q=0.8', supported)).toBe('fr');
    expect(negotiateLocale('de;q=0.9,hi;q=0.5', supported)).toBe('hi');
    expect(negotiateLocale(['ar-AE'], supported)).toBe('ar');
    expect(negotiateLocale('zz-invalid-@@', supported)).toBe('en');
    expect(negotiateLocale(undefined, supported)).toBe('en');
  });

  it('knows right-to-left languages', () => {
    expect(isRtl('ar-AE')).toBe(true);
    expect(textDirection('he')).toBe('rtl');
    expect(textDirection('hi-IN')).toBe('ltr');
  });
});

describe('translator', () => {
  const catalogues = {
    en: {
      'leave.balance': 'You have {days, plural, one {# day} other {# days}} left',
      'nav.home': 'Home',
    },
    fr: { 'leave.balance': 'Il vous reste {days, plural, one {# jour} other {# jours}}' },
  };

  it('formats plurals per locale and falls back to English', () => {
    const missing: string[] = [];
    const t = createTranslator(catalogues, 'fr', (key) => missing.push(key));
    expect(t('leave.balance', { days: 1 })).toBe('Il vous reste 1 jour');
    expect(t('leave.balance', { days: 3 })).toBe('Il vous reste 3 jours');
    expect(t('nav.home')).toBe('Home');
    expect(t('nope')).toBe('nope');
    expect(missing).toEqual(['nav.home', 'nope']);
  });

  it('validates catalogues against English', () => {
    expect(
      validateCatalogues({
        en: { a: 'Hello {name}', b: 'Bye' },
        fr: { a: 'Bonjour {nom}', c: 'extra' },
        hi: { a: 'नमस्ते {name', b: 'अलविदा' },
      }),
    ).toEqual([
      { locale: 'fr', key: 'b', problem: 'missing' },
      { locale: 'fr', key: 'a', problem: 'placeholder_mismatch' },
      { locale: 'fr', key: 'c', problem: 'extra' },
      { locale: 'hi', key: 'a', problem: 'invalid_syntax' },
    ]);
    expect(validateCatalogues(catalogues).filter((p) => p.problem !== 'missing')).toEqual([]);
  });
});

describe('money', () => {
  it('converts minor units exactly for each currency', () => {
    expect(minorToDecimalString('123450', 'INR')).toBe('1234.50');
    expect(minorToDecimalString(5, 'USD')).toBe('0.05');
    expect(minorToDecimalString(-5, 'USD')).toBe('-0.05');
    expect(minorToDecimalString(1500, 'JPY')).toBe('1500');
    expect(minorToDecimalString(1234, 'KWD')).toBe('1.234');
    expect(minorToDecimalString('900719925474099312', 'INR')).toBe('9007199254740993.12');
  });

  it('formats with local grouping', () => {
    expect(formatMoney('12345000', 'INR', 'en-IN')).toBe('₹1,23,450.00');
    expect(formatMoney(123456, 'EUR', 'de-DE')).toBe('1.234,56 €');
    expect(formatMoney('900719925474099312', 'USD', 'en-US')).toBe('$9,007,199,254,740,993.12');
  });
});

describe('dates', () => {
  it('shows instants in the business time zone', () => {
    expect(formatDateTime('2026-03-31T20:00:00Z', 'Asia/Kolkata', 'en-IN', 'date')).toBe(
      '1 Apr 2026',
    );
    expect(formatDateTime('2026-03-31T20:00:00Z', 'America/New_York', 'en-US', 'date')).toBe(
      'Mar 31, 2026',
    );
  });

  it('formats calendar dates without shifting the day', () => {
    expect(formatCalendarDate('2026-01-26', 'en-IN')).toBe('26 Jan 2026');
    expect(() => formatCalendarDate('26/01/2026', 'en')).toThrow();
  });
});
