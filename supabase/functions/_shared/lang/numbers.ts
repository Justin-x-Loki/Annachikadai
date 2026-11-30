// Number words (English / Tamil / Hindi, plus common ASR spellings) → numbers.
// Pure, no imports: runs in Deno, Metro and Vitest.

/** Number words that are safe to read as numbers anywhere in a phrase. */
export const NUMBER_WORDS: Readonly<Record<string, number>> = {
  // 1
  one: 1, onnu: 1, ondru: 1, oru: 1, ek: 1, ik: 1,
  // 2
  two: 2, rendu: 2, randu: 2, irandu: 2, irendu: 2, rendhu: 2,
  // 3
  three: 3, moonu: 3, munu: 3, moonru: 3, mooru: 3, teen: 3, tin: 3,
  // 4
  four: 4, naalu: 4, nalu: 4, naangu: 4, chaar: 4, char: 4,
  // 5
  five: 5, anju: 5, ainthu: 5, anchu: 5, paanch: 5, panch: 5,
  // 6
  six: 6, aaru: 6, chhe: 6, che: 6, chhah: 6,
  // 7
  seven: 7, ezhu: 7, yezhu: 7, saat: 7,
  // 8
  eight: 8, ettu: 8, aath: 8,
  // 9
  nine: 9, onbadhu: 9, onbathu: 9, onbadu: 9, nau: 9,
  // 10
  ten: 10, pathu: 10, patthu: 10, das: 10,
  // fractions
  half: 0.5, aadha: 0.5, adha: 0.5, aadhaa: 0.5, arai: 0.5, ara: 0.5, aadhi: 0.5, // "ara": Sarvam's spelling of arai (Wave 1.2, real speech)
  quarter: 0.25, paav: 0.25, pav: 0.25, kaal: 0.25,
  mukkal: 0.75, mukkaal: 0.75,
  dedh: 1.5, derh: 1.5, dhedh: 1.5, onnarai: 1.5, ondrarai: 1.5,
  dhai: 2.5, dhaai: 2.5, rendarai: 2.5, irandarai: 2.5,
};

/**
 * Words that are numbers only in context. "do" is also the English/Hindi verb ("give"); "sava" (1.25)
 * is only meaningful before a unit. Callers decide the context (see normalise.ts).
 */
export const AMBIGUOUS_NUMBER_WORDS: Readonly<Record<string, number>> = {
  do: 2,
  sava: 1.25,
  savaa: 1.25,
};

const UNICODE_FRACTIONS: Readonly<Record<string, number>> = { '½': 0.5, '¼': 0.25, '¾': 0.75 };

/** Digits ("2", "1.5", "1/2") and the unambiguous number words. Returns null for anything else. */
export function parseNumberToken(token: string): number | null {
  if (/^\d+(\.\d+)?$/.test(token)) return Number(token);
  const frac = /^(\d+)\/(\d+)$/.exec(token);
  if (frac) {
    const d = Number(frac[2]);
    return d === 0 ? null : Number(frac[1]) / d;
  }
  if (token in UNICODE_FRACTIONS) return UNICODE_FRACTIONS[token] ?? null;
  const w = NUMBER_WORDS[token];
  return w === undefined ? null : w;
}

/** The value of an ambiguous word ("do", "sava"), or null. Caller must have checked the context. */
export function parseAmbiguousNumber(token: string): number | null {
  const v = AMBIGUOUS_NUMBER_WORDS[token];
  return v === undefined ? null : v;
}

/** parseNumberToken, optionally also accepting ambiguous words (e.g. right after "bill"). */
export function parseNumber(token: string, allowAmbiguous = false): number | null {
  const v = parseNumberToken(token);
  if (v !== null) return v;
  return allowAmbiguous ? parseAmbiguousNumber(token) : null;
}

export function isAmbiguousNumberWord(token: string): boolean {
  return token in AMBIGUOUS_NUMBER_WORDS;
}
