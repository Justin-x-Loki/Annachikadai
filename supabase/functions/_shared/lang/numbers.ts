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
  ten: 10, pathu: 10, patthu: 10, das: 10, dus: 10,
  // 11..19, tens, hundred (prices and receipts: "irupadhu packet", "bees rupaye", "twenty")
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  padhinonnu: 11, pathinonnu: 11, panirendu: 12, pannendu: 12, padhimoonu: 13, pathimoonu: 13, padhinaalu: 14, pathinaalu: 14,
  padhinanju: 15, pathinanju: 15, padhinaaru: 16, pathinaaru: 16, padhinezhu: 17, pathinezhu: 17, padhinettu: 18, pathinettu: 18,
  pathombodhu: 19, pathonbathu: 19,
  irupadhu: 20, irupathu: 20, irubadhu: 20, irubathu: 20, irupadu: 20, muppadhu: 30, muppathu: 30, naarpadhu: 40, narpathu: 40,
  naarpathu: 40, aimbadhu: 50, aimpathu: 50, ambadhu: 50, aimbathu: 50, arubadhu: 60, arupathu: 60, ezhubadhu: 70, ezhupathu: 70,
  embadhu: 80, enbathu: 80, embathu: 80, thonnooru: 90, thonnuru: 90, nooru: 100, nuru: 100,
  gyarah: 11, barah: 12, baarah: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16, satrah: 17, atharah: 18, unnis: 19,
  bees: 20, tees: 30, chalees: 40, chaalis: 40, pachaas: 50, pachas: 50, sattar: 70, assi: 80, nabbe: 90, sau: 100,
  // fractions
  half: 0.5, aadha: 0.5, adha: 0.5, aadhaa: 0.5, arai: 0.5, ara: 0.5, aadhi: 0.5, // "ara": Sarvam's spelling of arai (Wave 1.2, real speech)
  quarter: 0.25, paav: 0.25, pav: 0.25, kaal: 0.25,
  mukkal: 0.75, mukkaal: 0.75,
  dedh: 1.5, derh: 1.5, dhedh: 1.5, onnarai: 1.5, onrarai: 1.5, ondrarai: 1.5,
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
