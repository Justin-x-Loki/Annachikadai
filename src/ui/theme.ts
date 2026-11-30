// Theme tokens. PRD §8: big text, high contrast, big touch targets, colour never the only signal.
export const colors = {
  bg: '#FFFFFF',
  surface: '#F4F4F0',
  text: '#111111',
  textMuted: '#4A4A4A',
  border: '#111111',
  primary: '#0B3D91',
  onPrimary: '#FFFFFF',
  danger: '#B00020',
  onDanger: '#FFFFFF',
  warnBg: '#FFF3C4',
  warn: '#7A4B00',
  ok: '#0A6B2E',
} as const;

/** The five open-bill colours. Always rendered together with the bill number. */
export const billColors = {
  1: { bg: '#D32F2F', fg: '#FFFFFF', name: 'Red' },
  2: { bg: '#1565C0', fg: '#FFFFFF', name: 'Blue' },
  3: { bg: '#2E7D32', fg: '#FFFFFF', name: 'Green' },
  4: { bg: '#F9A825', fg: '#111111', name: 'Yellow' },
  5: { bg: '#6A1B9A', fg: '#FFFFFF', name: 'Purple' },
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

export const radius = { md: 12, lg: 20 } as const;
