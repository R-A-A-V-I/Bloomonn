import { IntlMessageFormat } from 'intl-messageformat';

/**
 * Translations (DesignSystem.md: localization and RTL from Phase 1).
 *
 * Messages use ICU MessageFormat, for example:
 *   "leave.balance": "You have {days, plural, one {# day} other {# days}} left"
 * English (`en`) is the source catalogue; every other locale must have exactly the same keys and
 * the same placeholders.
 */
export type Catalogue = Readonly<Record<string, string>>;
export type Catalogues = Readonly<Record<string, Catalogue>>;

export const SOURCE_LOCALE = 'en';
const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'yi', 'dv']);

export function isRtl(locale: string): boolean {
  return RTL_LANGUAGES.has(new Intl.Locale(locale).language);
}

export function textDirection(locale: string): 'rtl' | 'ltr' {
  return isRtl(locale) ? 'rtl' : 'ltr';
}

/**
 * Picks the best supported locale from an Accept-Language header or a user preference list.
 * Falls back from region to language (`fr-CA` → `fr`), then to English.
 */
export function negotiateLocale(
  requested: string | readonly string[] | undefined,
  supported: readonly string[],
): string {
  const candidates =
    typeof requested === 'string'
      ? requested
          .split(',')
          .map((part) => {
            const [tag = '', ...params] = part.trim().split(';');
            const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
            return { tag: tag.trim(), q: q ? Number(q.slice(2)) : 1 };
          })
          .filter(
            (entry) => entry.tag && entry.tag !== '*' && Number.isFinite(entry.q) && entry.q > 0,
          )
          .sort((a, b) => b.q - a.q)
          .map((entry) => entry.tag)
      : [...(requested ?? [])];
  const canonical = new Map(supported.map((locale) => [locale.toLowerCase(), locale]));
  for (const candidate of candidates) {
    let tag: string;
    try {
      tag = Intl.getCanonicalLocales(candidate)[0] ?? '';
    } catch {
      continue;
    }
    const exact = canonical.get(tag.toLowerCase());
    if (exact) return exact;
    const language = canonical.get(new Intl.Locale(tag).language);
    if (language) return language;
  }
  return supported.includes(SOURCE_LOCALE) ? SOURCE_LOCALE : (supported[0] ?? SOURCE_LOCALE);
}

// Node types from the ICU parser: 1 argument, 2 number, 3 date, 4 time, 5 select, 6 plural, 8 tag.
const ARGUMENT_TYPES = new Set([1, 2, 3, 4, 5, 6]);

interface AstNode {
  type: number;
  value?: unknown;
  options?: Record<string, { value: AstNode[] }>;
  children?: AstNode[];
}

function argumentsOf(message: string, locale: string): Set<string> {
  const names = new Set<string>();
  const walk = (nodes: readonly AstNode[]): void => {
    for (const node of nodes) {
      if (ARGUMENT_TYPES.has(node.type) && typeof node.value === 'string') names.add(node.value);
      if (node.options) for (const option of Object.values(node.options)) walk(option.value);
      if (node.children) walk(node.children);
    }
  };
  walk(new IntlMessageFormat(message, locale).getAst() as unknown as AstNode[]);
  return names;
}

export interface CatalogueProblem {
  locale: string;
  key: string;
  problem: 'missing' | 'extra' | 'invalid_syntax' | 'placeholder_mismatch';
}

/** Checks every locale against the English source. Run in CI for every app's catalogues. */
export function validateCatalogues(catalogues: Catalogues): CatalogueProblem[] {
  const source = catalogues[SOURCE_LOCALE];
  if (!source) return [{ locale: SOURCE_LOCALE, key: '*', problem: 'missing' }];
  const problems: CatalogueProblem[] = [];
  const sourceArgs = new Map<string, Set<string>>();
  for (const [key, message] of Object.entries(source)) {
    try {
      sourceArgs.set(key, argumentsOf(message, SOURCE_LOCALE));
    } catch {
      problems.push({ locale: SOURCE_LOCALE, key, problem: 'invalid_syntax' });
    }
  }
  for (const [locale, catalogue] of Object.entries(catalogues)) {
    if (locale === SOURCE_LOCALE) continue;
    for (const key of Object.keys(source)) {
      if (!(key in catalogue)) problems.push({ locale, key, problem: 'missing' });
    }
    for (const [key, message] of Object.entries(catalogue)) {
      if (!(key in source)) {
        problems.push({ locale, key, problem: 'extra' });
        continue;
      }
      let args: Set<string>;
      try {
        args = argumentsOf(message, locale);
      } catch {
        problems.push({ locale, key, problem: 'invalid_syntax' });
        continue;
      }
      const expected = sourceArgs.get(key);
      if (
        expected &&
        (expected.size !== args.size || [...expected].some((name) => !args.has(name)))
      ) {
        problems.push({ locale, key, problem: 'placeholder_mismatch' });
      }
    }
  }
  return problems;
}

export type Translate = (key: string, values?: Record<string, string | number | Date>) => string;

/**
 * Returns a translator for one locale. Missing keys fall back to English; a key missing in English
 * too returns the key itself and is reported through `onMissing`, so a screen never crashes.
 */
export function createTranslator(
  catalogues: Catalogues,
  locale: string,
  onMissing: (key: string, locale: string) => void = () => undefined,
): Translate {
  const cache = new Map<string, IntlMessageFormat>();
  return (key, values) => {
    const chosen = catalogues[locale]?.[key] !== undefined ? locale : SOURCE_LOCALE;
    const message = catalogues[chosen]?.[key];
    if (message === undefined) {
      onMissing(key, locale);
      return key;
    }
    if (chosen !== locale) onMissing(key, locale);
    const cacheKey = `${chosen}\u0000${key}`;
    let format = cache.get(cacheKey);
    if (!format) {
      format = new IntlMessageFormat(message, chosen);
      cache.set(cacheKey, format);
    }
    return String(format.format(values));
  };
}
