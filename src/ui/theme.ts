// Theme tokens. PRD §8: big text, high contrast, big touch targets, colour never the only signal.
// Palette: "warm kirana" — saffron + turmeric + leaf green on a cream counter-top.
export const colors = {
  bg: '#FFF8EE',
  surface: '#FFFFFF',
  surfaceAlt: '#FFF0DB',
  text: '#2B1D0E',
  textMuted: '#6B5A45',
  border: '#EAD9C0',
  borderStrong: '#2B1D0E',
  primary: '#D9480F',
  primaryDark: '#A8370A',
  primarySoft: '#FFE8D6',
  onPrimary: '#FFFFFF',
  turmeric: '#F59F00',
  turmericSoft: '#FFF3BF',
  leaf: '#2B8A3E',
  leafSoft: '#E3F5E6',
  danger: '#C92A2A',
  dangerSoft: '#FFE3E3',
  onDanger: '#FFFFFF',
  warnBg: '#FFF3BF',
  warn: '#8A5A00',
  ok: '#2B8A3E',
} as const;

/** Header / hero gradient stops (saffron → deep saffron). */
export const gradients = {
  saffron: ['#F76707', '#D9480F', '#A8370A'],
  leaf: ['#37B24D', '#2B8A3E'],
  sunrise: ['#FFD43B', '#F59F00', '#F76707'],
} as const;

/** The five open-bill colours. Always rendered together with the bill number. */
export const billColors = {
  1: { bg: '#E03131', fg: '#FFFFFF', name: 'Red' },
  2: { bg: '#1971C2', fg: '#FFFFFF', name: 'Blue' },
  3: { bg: '#2F9E44', fg: '#FFFFFF', name: 'Green' },
  4: { bg: '#FAB005', fg: '#2B1D0E', name: 'Yellow' },
  5: { bg: '#7048E8', fg: '#FFFFFF', name: 'Purple' },
} as const;

export const fontSize = {
  base: 22,
  small: 18,
  large: 28,
  total: 48,
  title: 36,
} as const;

export const space = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 } as const;

export const touch = { min: 56 } as const;

export const radius = { sm: 10, md: 16, lg: 24, pill: 999 } as const;

/** Cross-platform shadows (RN `boxShadow`, also understood by react-native-web). */
export const shadow = {
  sm: { boxShadow: '0px 2px 6px rgba(80, 45, 10, 0.08)' },
  md: { boxShadow: '0px 6px 18px rgba(80, 45, 10, 0.12)' },
  lg: { boxShadow: '0px 12px 32px rgba(80, 45, 10, 0.18)' },
  glow: { boxShadow: '0px 8px 24px rgba(217, 72, 15, 0.35)' },
} as const;
