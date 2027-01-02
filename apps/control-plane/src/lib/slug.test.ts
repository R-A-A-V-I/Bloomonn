import { describe, expect, it } from 'vitest';
import { suggestSlug } from './slug';

describe('suggestSlug', () => {
  it('drops legal forms, accents and punctuation', () => {
    expect(suggestSlug('Acme Foods Pvt. Ltd.')).toBe('acme-foods');
    expect(suggestSlug('Café Müller GmbH')).toBe('cafe-muller');
    expect(suggestSlug("O'Neil & Sons")).toBe('oneil-and-sons');
    expect(suggestSlug('पंजाब')).toBe('');
    expect(suggestSlug('x'.repeat(39) + ' yy')).toBe('x'.repeat(39));
  });
});
