/** FNV-1a 32-bit hash: deterministic, pure, no platform APIs. */
export function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Normalise a spoken phrase the way the aliases table requires. Combining marks (\p{M}) are kept:
 * Tamil and Devanagari vowel signs and viramas are category M, and dropping them would split
 * "பார்லே ஜி" into loose consonants.
 */
export function normalisePhrase(s: string): string {
  return s
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}
