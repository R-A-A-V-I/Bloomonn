/**
 * The single source of Bloomonn's design tokens (docs/engineering/DesignSystem.md).
 * Brand colours are fixed by the brand kit. Everything else here is derived for product UI and is
 * checked for contrast by tokens.test.ts.
 */

/** Brand kit colours. Green and the gradient are accents only, never text or the only signal. */
export const brand = {
  navy: '#0B0D47',
  purple: '#6A00FF',
  pink: '#FF3D8D',
  orange: '#FF8A00',
  green: '#7ED957',
  mist: '#EAEAFF',
} as const;

/** Neutrals tinted towards navy, so greys sit with the brand instead of looking generic. */
export const ink = {
  950: '#070830',
  900: '#0B0D47',
  800: '#22245C',
  700: '#3A3C70',
  600: '#4E5082',
  500: '#6A6C98',
  400: '#9294B8',
  300: '#BDBED9',
  200: '#DCDCF0',
  100: '#EEEEF9',
  50: '#F7F7FD',
  0: '#FFFFFF',
} as const;

/** Semantic colours: text, background and border per tone. Always paired with an icon or word. */
export const tone = {
  success: { fg: '#1E6B10', bg: '#E6F7DE', border: '#9FD98A' },
  warning: { fg: '#8A4600', bg: '#FFF1DE', border: '#FFC477' },
  danger: { fg: '#B0124C', bg: '#FFE6EF', border: '#FF9DC0' },
  info: { fg: '#4A00C4', bg: '#F0E8FF', border: '#C4A4FF' },
} as const;

/** Roles the UI uses; components refer to these, not to raw palette values. */
export const color = {
  background: ink[50],
  surface: ink[0],
  surfaceMuted: ink[100],
  surfaceBrand: brand.navy,
  text: ink[900],
  textMuted: ink[600],
  textSubtle: ink[500],
  textOnBrand: ink[0],
  border: ink[200],
  borderStrong: ink[300],
  primary: brand.purple,
  primaryHover: '#5800D6',
  primaryText: ink[0],
  focus: brand.purple,
  link: '#5800D6',
} as const;

/** Provisional choice (2027-01-01); swapping the typeface means changing only this value. */
const family = 'Figtree';

export const font = {
  /** Bare family name, for React Native (fontFamily takes one name, not a CSS stack). */
  family,
  /** CSS stack for web and Electron. */
  sans: `'${family} Variable', '${family}', 'Noto Sans', ui-sans-serif, system-ui, sans-serif`,
  mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
} as const;

/** Type scale in px with line heights; 14 px is the default for dense product screens. */
export const text = {
  xs: { size: 12, line: 16 },
  sm: { size: 14, line: 20 },
  md: { size: 16, line: 24 },
  lg: { size: 18, line: 28 },
  xl: { size: 20, line: 28 },
  '2xl': { size: 24, line: 32 },
  '3xl': { size: 30, line: 36 },
  '4xl': { size: 36, line: 44 },
} as const;

export const weight = { regular: 400, medium: 500, semibold: 600, bold: 700 } as const;

/** 4 px base; the rhythm is 8/12/16/24/32. */
export const spacingBase = 4;
export const space = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  12: 48,
  16: 64,
} as const;

/** Restrained radii. */
export const radius = { sm: 4, md: 6, lg: 8, xl: 12, full: 9999 } as const;

export const shadow = {
  sm: '0 1px 2px rgb(11 13 71 / 0.06)',
  md: '0 2px 8px rgb(11 13 71 / 0.08)',
  lg: '0 12px 32px rgb(11 13 71 / 0.14)',
} as const;

export const motion = {
  fast: 120,
  base: 180,
  slow: 280,
  easing: 'cubic-bezier(0.2, 0, 0, 1)',
} as const;

/** Brand gradient (stops for React Native, CSS for web), for brand moments only (sign-in panel, logo), not for every card. */
export const gradientStops = [brand.purple, brand.pink, brand.orange] as const;

export const gradient = {
  brand: `linear-gradient(135deg, ${brand.purple} 0%, ${brand.pink} 55%, ${brand.orange} 100%)`,
} as const;
