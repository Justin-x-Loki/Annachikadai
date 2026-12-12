// Theme tokens. PRD §8: big text, high contrast, big touch targets, colour never the only signal.
// Palette: "Annachi teal" (Dec 2026 redesign, desktop + mobile mockups): deep teal primary, terracotta and
// crimson accents, mint for success, on a cool off-white counter-top. Type: Instrument Sans for
// text, Alatsi for big numbers and headings, Spline Sans Mono for key caps (loaded in public/index.html).
import { Dimensions } from 'react-native';

/** Phones (narrow screens) get a tighter scale: same layout and features, smaller type and spacing.
 *  Read once at start-up because every StyleSheet is built from these tokens at module load. */
const START_WIDTH = (() => {
  try {
    const { width, height } = Dimensions.get('window');
    return Math.min(width || 1024, height || 1024);
  } catch {
    return 1024;
  }
})();
export const IS_PHONE = START_WIDTH < 600;
/** Very small phones (e.g. 360 px Androids) shrink a little more. */
const PHONE_SCALE = START_WIDTH < 380 ? 0.78 : 0.84;

/** Scale a hard-coded size (px) for the phone layout; unchanged on tablets and desktop. */
export function ms(n: number): number {
  return IS_PHONE ? Math.round(n * PHONE_SCALE) : n;
}

export const colors = {
  bg: '#F6FAFB',
  surface: '#FFFFFF',
  /** Table heads, inputs, quiet panels (surface-container-low). */
  surfaceAlt: '#F0F4F5',
  /** Chips, steppers (surface-container). */
  surfaceMuted: '#EAEFF0',
  /** Selected nav item, qty badge (surface-variant). */
  surfaceVariant: '#D9E5E6',
  text: '#181C1D',
  textMuted: '#3E494A',
  border: '#BDC9CA',
  borderStrong: '#181C1D',
  /** Brand teal: talk button, header, main actions (primary-container). */
  primary: '#047B86',
  /** Teal for text and icons on light backgrounds (primary). */
  primaryDark: '#006069',
  primarySoft: '#D9E5E6',
  onPrimary: '#FFFFFF',
  /** Deep teal: "Close bill", confirmations (secondary). */
  secondary: '#083A44',
  onSecondary: '#FFFFFF',
  terracotta: '#ED7B36',
  crimson: '#B6520A',
  /** Accent text on light backgrounds (tertiary). */
  accent: '#923E00',
  accentSoft: '#FFF1EC',
  mint: '#D8F6FF',
  onMint: '#083A44',
  // Older names, kept so every screen picks the new palette up.
  turmeric: '#ED7B36',
  turmericSoft: '#FFF1EC',
  leaf: '#083A44',
  leafSoft: '#D8F6FF',
  danger: '#BA1A1A',
  dangerSoft: '#FFDAD6',
  onDanger: '#FFFFFF',
  warnBg: '#FFF1EC',
  warn: '#923E00',
  ok: '#047B86',
} as const;

/** Header / hero fills. The redesign is flat; two equal stops keep Gradient users flat too. */
export const gradients = {
  saffron: ['#047B86', '#047B86'],
  leaf: ['#083A44', '#083A44'],
  sunrise: ['#ED7B36', '#B6520A'],
} as const;

/** The five open-bill colours. Always rendered together with the bill number. */
export const billColors = {
  1: { bg: '#B6520A', fg: '#FFFFFF', name: 'Crimson' },
  2: { bg: '#1F5FA8', fg: '#FFFFFF', name: 'Blue' },
  3: { bg: '#2E7D4F', fg: '#FFFFFF', name: 'Green' },
  4: { bg: '#E8A317', fg: '#181C1D', name: 'Yellow' },
  5: { bg: '#6A4BC4', fg: '#FFFFFF', name: 'Purple' },
} as const;

const SANS_FALLBACK =
  '"Noto Sans Tamil", "Noto Sans Devanagari", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** Font families. Alatsi has one weight (400): use it with fontWeight '400'. */
export const fonts = {
  body: `"Instrument Sans", ${SANS_FALLBACK}`,
  display: `Alatsi, "Instrument Sans", ${SANS_FALLBACK}`,
  mono: '"Spline Sans Mono", ui-monospace, Menlo, Consolas, monospace',
} as const;

export const fontSize = IS_PHONE
  ? { base: 17, small: 14, large: 21, total: 36, title: 27 }
  : { base: 22, small: 18, large: 28, total: 48, title: 36 };

export const space = IS_PHONE
  ? { xs: 4, sm: 6, md: 12, lg: 16, xl: 24 }
  : { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 };

export const touch = { min: IS_PHONE ? 48 : 56 };

export const radius = { sm: 8, md: 12, lg: 16, xl: 24, pill: 999 } as const;

/** Cross-platform shadows (RN `boxShadow`, also understood by react-native-web). */
export const shadow = {
  sm: { boxShadow: '0px 1px 3px rgba(8, 58, 68, 0.08)' },
  md: { boxShadow: '0px 4px 12px rgba(8, 58, 68, 0.10)' },
  lg: { boxShadow: '0px 10px 28px rgba(8, 58, 68, 0.14)' },
  glow: { boxShadow: '0px 6px 18px rgba(4, 123, 134, 0.30)' },
} as const;

/** Wide screens (desktop / tablet landscape) get the sidebar and two-column counter. */
export const DESKTOP_MIN_WIDTH = 1024;
