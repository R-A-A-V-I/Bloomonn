import { describe, expect, it } from 'vitest';
import { contrast } from './contrast.js';
import { renderCss } from './render.js';
import { brand, color, ink, tone } from './tokens.js';

const AA_TEXT = 4.5;
const AA_LARGE_OR_UI = 3;

describe('contrast', () => {
  it('matches known WCAG values', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2);
  });
});

describe('text colours meet WCAG 2.2 AA', () => {
  const pairs: [string, string, string][] = [
    ['text on surface', color.text, color.surface],
    ['text on background', color.text, color.background],
    ['muted text on surface', color.textMuted, color.surface],
    ['muted text on background', color.textMuted, color.background],
    ['muted text on muted surface', color.textMuted, color.surfaceMuted],
    ['subtle text on surface', color.textSubtle, color.surface],
    ['text on brand surface', color.textOnBrand, color.surfaceBrand],
    ['primary button text', color.primaryText, color.primary],
    ['primary button hover text', color.primaryText, color.primaryHover],
    ['link on surface', color.link, color.surface],
    ['navy on mist', brand.navy, brand.mist],
    ...Object.entries(tone).flatMap(([name, t]): [string, string, string][] => [
      [`${name} text on its background`, t.fg, t.bg],
      [`${name} text on surface`, t.fg, color.surface],
    ]),
  ];
  it.each(pairs)('%s', (_name, fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe('non-text contrast', () => {
  it('focus ring and strong borders are visible (3:1)', () => {
    expect(contrast(color.focus, color.surface)).toBeGreaterThanOrEqual(AA_LARGE_OR_UI);
    expect(contrast(color.focus, color.background)).toBeGreaterThanOrEqual(AA_LARGE_OR_UI);
    expect(contrast(ink[500], color.surface)).toBeGreaterThanOrEqual(AA_LARGE_OR_UI);
  });

  it('keeps green as an accent: it fails as text, so it must never be used for text', () => {
    expect(contrast(brand.green, color.surface)).toBeLessThan(AA_LARGE_OR_UI);
  });
});

describe('generated outputs', () => {
  it('produces CSS variables and a Tailwind theme with the same tokens', () => {
    const css = renderCss();
    expect(css).toContain('--bn-brand-purple: #6A00FF;');
    expect(css).toContain('--color-primary: var(--bn-primary);');
    expect(css).toContain('--font-sans: var(--bn-font-sans);');
    expect(css).toContain("--bn-font-sans: 'Figtree Variable'");
    expect(css).toContain('prefers-reduced-motion');
  });

  it('stays usable from React Native: plain numbers and hex colours, one font family name', async () => {
    const tokens = await import('./index.js');
    expect(tokens.font.family).not.toMatch(/[,']/);
    expect(tokens.font.sans).toContain(tokens.font.family);
    for (const value of Object.values(tokens.space)) expect(typeof value).toBe('number');
    for (const value of Object.values(tokens.radius)) expect(typeof value).toBe('number');
    for (const value of Object.values(tokens.color)) expect(value).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(tokens.gradientStops).toHaveLength(3);
  });
});
