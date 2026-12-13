// Transcript pre-normaliser (round 3 audit §4.1, §4.2). Runs FIRST in the voice pipeline, before
// segmentUtterance. The raw transcript is kept by the caller for display and telemetry; only the
// normalised text is segmented.
//
// Steps, in order:
//  1. Native script. Tamil- and Hindi-script keywords (bill, numbers 1-10, half, kg, litre, packet,
//     ready, order, close, ...) map straight to canonical Latin tokens; every other Devanagari / Tamil
//     word is transliterated (table-driven; Devanagari drops the word-final schwa).
//  2. Bill homophones, only in the slot directly after bill/bil/pil/beel (+ optional number/no):
//     to/too/tu/tow -> 2, won/van -> 1, for/fore -> 4, free/tree -> 3.
//  3. Order codes: a run of spoken or numeric digits totalling exactly 4 digits ("4 8 2 1", "48 21",
//     "four eight two one", "naalu ettu rendu onnu") is joined, but ONLY within two tokens of an
//     order / ready / pickup / code word. "Bill 1, 2 kilo sugar, 3 Maggi" is left alone.
//  4. Word repairs that need the matcher (try both, keep the higher score): a number word fused to
//     the product ("orupaarleji" -> "oru paarleji") and one stray leading vowel ("esurf" -> "surf").
//     These run only when the caller passes a `score` function.
// Pure, no I/O: runs in Deno, Metro and Vitest.
import { isCreditVocabulary } from './credit-phrases.ts';
import { isRemoveVocabulary } from './remove-phrases.ts';
import { isFillerWord, isSizeWord, isUnitWord } from './normalise.ts';
import { NUMBER_WORDS, parseNumberToken } from './numbers.ts';

export interface PrenormaliseOptions {
  /** Best matcher score (0..1) for a product phrase. Enables the try-both word repairs. */
  score?: (phrase: string) => number;
}

export interface PrenormaliseResult {
  /** The text to segment. */
  text: string;
  /** The transcript exactly as received. */
  raw: string;
  /** Which steps changed something (diagnostics / telemetry). */
  changes: string[];
  /** True when the transcript contained Devanagari or Tamil script. */
  native_script: boolean;
}

// ---------------------------------------------------------------------------------------------
// 1a. Native-script keyword tables -> canonical tokens
// ---------------------------------------------------------------------------------------------

/** Tamil-script keywords. Values are tokens the segmenter / normaliser already understand. */
export const TAMIL_KEYWORDS: Readonly<Record<string, string>> = {
  'பில்': 'bill', 'பில்லு': 'bill',
  'ஒன்று': '1', 'ஒண்ணு': '1', 'ஒன்னு': '1', 'ஒரு': '1',
  'இரண்டு': '2', 'ரெண்டு': '2',
  'மூன்று': '3', 'மூணு': '3',
  'நான்கு': '4', 'நாலு': '4',
  'ஐந்து': '5', 'அஞ்சு': '5',
  'ஆறு': '6',
  'ஏழு': '7',
  'எட்டு': '8',
  'ஒன்பது': '9',
  'பத்து': '10',
  'அரை': 'half',
  'கிலோ': 'kg',
  'லிட்டர்': 'litre', 'லிட்டரு': 'litre',
  'பாக்கெட்': 'packet', 'பாக்கெட்டு': 'packet', 'பேக்கெட்': 'packet',
  'ரெடி': 'ready', 'தயார்': 'ready',
  'ஆர்டர்': 'order', 'ஆடர்': 'order',
  'மூடு': 'close', 'க்ளோஸ்': 'close', 'குளோஸ்': 'close', 'கிளோஸ்': 'close',
  'கேன்சல்': 'cancel', 'ரத்து': 'cancel',
  'பிக்கப்': 'pickup', 'பிக்அப்': 'pickup',
  'கேஷ்': 'cash', 'கடன்': 'kadan',
  'ஸ்டாக்': 'stock',
  'சின்ன': 'chinna', 'சின்னது': 'chinna', 'பெரிய': 'periya', 'பெரியது': 'periya',
};

/** Hindi-script keywords. "दो" stays the ambiguous word "do" (2 or "give"); normalise.ts decides. */
export const HINDI_KEYWORDS: Readonly<Record<string, string>> = {
  'बिल': 'bill',
  'एक': '1',
  'दो': 'do',
  'तीन': '3',
  'चार': '4',
  'पांच': '5', 'पाँच': '5',
  'छह': '6', 'छः': '6', 'छे': '6',
  'सात': '7',
  'आठ': '8',
  'नौ': '9',
  'दस': '10',
  'आधा': 'half', 'आधी': 'half',
  'किलो': 'kg',
  'लीटर': 'litre', 'लिटर': 'litre',
  'पैकेट': 'packet', 'पैकिट': 'packet',
  'तैयार': 'ready', 'रेडी': 'ready',
  'ऑर्डर': 'order', 'आर्डर': 'order', 'ओर्डर': 'order',
  'बंद': 'close', 'बन्द': 'close', 'क्लोज': 'close', 'क्लोज़': 'close',
  'कैंसल': 'cancel', 'रद्द': 'cancel',
  'पिकअप': 'pickup',
  'कैश': 'cash', 'नकद': 'cash', 'उधार': 'udhaar',
  'स्टॉक': 'stock',
  'छोटा': 'chhota', 'छोटी': 'chhota', 'बड़ा': 'bada', 'बड़ी': 'bada',
};

// ---------------------------------------------------------------------------------------------
// 1b. Devanagari -> Latin
// ---------------------------------------------------------------------------------------------

const DEVA_CONSONANTS: Readonly<Record<string, string>> = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'ळ': 'l',
  'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
};
/** Consonant + nukta. */
const DEVA_NUKTA: Readonly<Record<string, string>> = { 'क': 'k', 'ख': 'kh', 'ग': 'g', 'ज': 'z', 'ड': 'r', 'ढ': 'rh', 'फ': 'f' };
const DEVA_VOWELS: Readonly<Record<string, string>> = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri',
  'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e',
};
const DEVA_MATRAS: Readonly<Record<string, string>> = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
};
const DEVA_VIRAMA = '्';
const DEVA_NUKTA_SIGN = '़';
/** Anusvara, chandrabindu -> n; visarga -> h. */
const DEVA_MODIFIERS: Readonly<Record<string, string>> = { 'ं': 'n', 'ँ': 'n', 'ः': 'h' };
const DEVA_DIGITS = '०१२३४५६७८९';

interface Syl {
  /** The Devanagari consonant letter ('' for an independent vowel). */
  src: string;
  /** Latin consonant, '' for an independent vowel. */
  c: string;
  /** Explicit vowel; '' = virama (no vowel); null = inherent schwa. */
  v: string | null;
  /** Anusvara etc. that follows the vowel. */
  tail: string;
  dropped: boolean;
}

/** One Devanagari word -> Latin. Drops the word-final schwa and medial schwas in V C _ C V. */
export function transliterateDevanagariWord(word: string): string {
  const syls: Syl[] = [];
  let digits = '';
  for (const ch of word.normalize('NFC')) {
    const last = syls[syls.length - 1];
    const di = DEVA_DIGITS.indexOf(ch);
    if (di >= 0) {
      digits += String(di);
      continue;
    }
    if (ch in DEVA_CONSONANTS) syls.push({ src: ch, c: DEVA_CONSONANTS[ch] as string, v: null, tail: '', dropped: false });
    else if (ch in DEVA_VOWELS) syls.push({ src: '', c: '', v: DEVA_VOWELS[ch] as string, tail: '', dropped: false });
    else if (ch === DEVA_NUKTA_SIGN && last && last.v === null) last.c = DEVA_NUKTA[last.src] ?? last.c; else if (ch in DEVA_MATRAS && last && last.c) last.v = DEVA_MATRAS[ch] as string;
    else if (ch === DEVA_VIRAMA && last && last.c) last.v = '';
    else if (ch in DEVA_MODIFIERS && last) last.tail += DEVA_MODIFIERS[ch] as string;
  }
  if (syls.length === 0) return digits;

  const voiced = (s: Syl | undefined): boolean => !!s && !s.dropped && s.v !== '';
  // Word-final schwa: "नमक" -> namak, "सर्फ" -> sarph. A one-syllable word keeps it ("न" -> na).
  const final = syls[syls.length - 1] as Syl;
  if (syls.length > 1 && final.c && final.v === null && !final.tail) final.dropped = true;
  // Medial schwa, right to left: "पारले" -> paarle, "अदरक" -> adrak, but "नमक" keeps "ma".
  for (let i = syls.length - 2; i >= 1; i--) {
    const s = syls[i] as Syl;
    if (!s.c || s.v !== null || s.tail) continue;
    if (voiced(syls[i - 1]) && voiced(syls[i + 1])) s.dropped = true;
  }
  // A word-final long "aa" is written "a", as people romanise it: "छोटा" -> chhota, "आटा" -> aata.
  if (syls.length > 1 && final.c && final.v === 'aa' && !final.tail) final.v = 'a';
  return digits + syls.map((s) => s.c + (s.v === null ? (s.dropped ? '' : 'a') : s.v) + s.tail).join('');
}

// ---------------------------------------------------------------------------------------------
// 1c. Tamil -> Latin
// ---------------------------------------------------------------------------------------------

/** [unvoiced, voiced]: Tamil script does not mark voicing, context does (after a nasal / between vowels). */
const TAMIL_STOPS: Readonly<Record<string, readonly [string, string]>> = {
  'க': ['k', 'g'], 'ச': ['s', 's'], 'ட': ['t', 'd'], 'த': ['th', 'dh'], 'ப': ['p', 'b'],
};
const TAMIL_CONSONANTS: Readonly<Record<string, string>> = {
  'ங': 'n', 'ஞ': 'n', 'ண': 'n', 'ந': 'n', 'ம': 'm', 'ன': 'n',
  'ய': 'y', 'ர': 'r', 'ல': 'l', 'வ': 'v', 'ழ': 'zh', 'ள': 'l', 'ற': 'r',
  'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h',
};
const TAMIL_NASALS = new Set(['ங', 'ஞ', 'ண', 'ந', 'ம', 'ன']);
const TAMIL_VOWELS: Readonly<Record<string, string>> = {
  'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ee', 'உ': 'u', 'ஊ': 'oo',
  'எ': 'e', 'ஏ': 'e', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'o', 'ஔ': 'au',
};
const TAMIL_MATRAS: Readonly<Record<string, string>> = {
  'ா': 'aa', 'ி': 'i', 'ீ': 'ee', 'ு': 'u', 'ூ': 'oo',
  'ெ': 'e', 'ே': 'e', 'ை': 'ai', 'ொ': 'o', 'ோ': 'o', 'ௌ': 'au',
};
const TAMIL_PULLI = '்';
const TAMIL_AYTHAM = 'ஃ';

interface TaSyl {
  /** The Tamil consonant letter, '' for an independent vowel. */
  ch: string;
  /** Explicit vowel; '' = pulli; null = inherent "a" (always pronounced in Tamil). */
  v: string | null;
  /** Preceded by aytham: ஃப = f, ஃஜ = z. */
  aytham: boolean;
}

/** One Tamil word -> Latin, with the usual voicing rules ("ரெண்டு" -> rendu, "சக்கரை" -> sakkarai). */
export function transliterateTamilWord(word: string): string {
  const syls: TaSyl[] = [];
  let aytham = false;
  for (const ch of word.normalize('NFC')) {
    const last = syls[syls.length - 1];
    if (ch === TAMIL_AYTHAM) aytham = true;
    else if (ch in TAMIL_STOPS || ch in TAMIL_CONSONANTS) {
      syls.push({ ch, v: null, aytham });
      aytham = false;
    } else if (ch in TAMIL_VOWELS) syls.push({ ch: '', v: TAMIL_VOWELS[ch] as string, aytham: false });
    else if (ch in TAMIL_MATRAS && last && last.ch) last.v = TAMIL_MATRAS[ch] as string;
    else if (ch === TAMIL_PULLI && last && last.ch) last.v = '';
  }
  let out = '';
  syls.forEach((s, i) => {
    const vowel = s.v === null ? 'a' : s.v;
    if (!s.ch) {
      out += vowel;
      return;
    }
    let c: string;
    const stop = TAMIL_STOPS[s.ch];
    const prev = syls[i - 1];
    const next = syls[i + 1];
    if (s.aytham && s.ch === 'ப') c = 'f';
    else if (s.aytham && s.ch === 'ஜ') c = 'z';
    // Geminate ச்ச is "cch" ("பச்சை" -> pacchai), not "ss".
    else if (s.ch === 'ச' && s.v === '' && next?.ch === 'ச') c = 'c';
    else if (s.ch === 'ச' && prev?.ch === 'ச' && prev.v === '') c = 'ch';
    else if (stop) {
      const afterNasal = !!prev && prev.v === '' && TAMIL_NASALS.has(prev.ch);
      const betweenVowels = !!prev && prev.v !== '' && s.v !== '';
      c = afterNasal || betweenVowels ? stop[1] : stop[0];
    } else c = TAMIL_CONSONANTS[s.ch] as string;
    out += c + vowel;
  });
  return out;
}

const DEVA_RUN = /[ऀ-ॿ]+/g;
const TAMIL_RUN = /[஀-௿]+/g;

/** Keyword tables first, then transliteration, for every Devanagari / Tamil word in the text. */
export function romaniseNativeScript(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[।॥]/g, '. ')
    .replace(DEVA_RUN, (w) => HINDI_KEYWORDS[w.normalize('NFC')] ?? transliterateDevanagariWord(w))
    .replace(TAMIL_RUN, (w) => TAMIL_KEYWORDS[w] ?? transliterateTamilWord(w));
}

// ---------------------------------------------------------------------------------------------
// 2. Bill homophones
// ---------------------------------------------------------------------------------------------

const BILL_HOMOPHONES: Readonly<Record<string, string>> = {
  to: '2', too: '2', tu: '2', tow: '2',
  won: '1', van: '1',
  for: '4', fore: '4',
  free: '3', tree: '3',
};
const BILL_HOMOPHONE_RE = new RegExp(
  `\\b(bill|bil|pil|beel)(\\s+)(?:(?:number|no)\\.?\\s+)?(${Object.keys(BILL_HOMOPHONES).join('|')})\\b`,
  'gi',
);
const BILL_NUMBER_WORDS = Object.keys(NUMBER_WORDS).filter((w) => {
  const v = NUMBER_WORDS[w] as number;
  return Number.isInteger(v) && v >= 1 && v <= 5;
});
/** "pil 2", "beel do": ASR spellings of "bill", only when a bill number follows. */
const BILL_SPELLING_RE = new RegExp(`\\b(pil|beel)(?=\\s+(?:(?:number|no)\\.?\\s+)?(?:[1-5]\\b|(?:${[...BILL_NUMBER_WORDS, 'do'].join('|')})\\b))`, 'gi');

export function fixBillHomophones(text: string): string {
  return text
    .replace(BILL_HOMOPHONE_RE, (_m, b: string, sp: string, w: string) => {
      const head = /^bil/i.test(b) ? b : 'bill';
      return `${head}${sp}${BILL_HOMOPHONES[w.toLowerCase()] as string}`;
    })
    .replace(BILL_SPELLING_RE, 'bill');
}

// ---------------------------------------------------------------------------------------------
// 2b. Bill references with case suffixes (reliability fix 2, production log)
// ---------------------------------------------------------------------------------------------

/** Bill numbers 1..5 as speech-to-text writes them after "bill". "do" is 2 here (only after "bill"). */
const BILL_REF_NUMBERS: Readonly<Record<string, number>> = {
  one: 1, onnu: 1, oru: 1, ondru: 1, ek: 1, '1': 1,
  two: 2, rendu: 2, randu: 2, irandu: 2, rendhu: 2, do: 2, '2': 2,
  three: 3, moonu: 3, munu: 3, teen: 3, '3': 3,
  four: 4, naalu: 4, nalu: 4, chaar: 4, char: 4, '4': 4,
  five: 5, anju: 5, paanch: 5, panch: 5, '5': 5,
};
/** Tamil / Hindi case endings on a bill number: "two-la", "twola", "onnukku", "one-ukku", "rendukku",
 *  "2 ku", "do mein". Longest first so "ukku" wins over "ku". */
const BILL_SUFFIXES = ['ukkaga', 'kkaga', 'ukku', 'kku', 'ku', 'kaga', 'lae', 'la', 'le', 'il', 'ile', 'ko', 'ke', 'mein', 'me', 'pe', 'par'];
/** "rendavadhu bill", "doosra bill", "second bill": the n-th bill. */
const BILL_ORDINALS: Readonly<Record<string, number>> = {
  first: 1, mudhal: 1, mudhalavadhu: 1, mudhalavathu: 1, modhal: 1, pehla: 1, pehli: 1, pehle: 1, pahla: 1,
  second: 2, rendavadhu: 2, randavadhu: 2, rendavathu: 2, irandavadhu: 2, doosra: 2, dusra: 2, doosre: 2, dusre: 2, doosri: 2,
  third: 3, moonavadhu: 3, munavadhu: 3, moonavathu: 3, teesra: 3, tisra: 3, teesre: 3,
  fourth: 4, naalavadhu: 4, chautha: 4, chauthe: 4,
  fifth: 5, anjavadhu: 5,
};
const altOf = (xs: readonly string[]): string => [...xs].sort((a, b) => b.length - a.length).join('|');
const SUFFIX_ALT = altOf(BILL_SUFFIXES);
/** "bill [number|no|nambar] <n><suffix>" / "bill <n> <suffix>". The suffix must end the word. */
const BILL_SUFFIX_RE = new RegExp(
  `\\b(bill|bil|beel|pil)(\\s+)(?:(?:number|no\\.?|nambar|numbar)\\s+)?(${altOf(Object.keys(BILL_REF_NUMBERS))})(?:-|\\s+)?(${SUFFIX_ALT})\\b`,
  'gi',
);
/** "bill number two": the "number" word goes (tryBill already skips it; the scan sheet needs it gone). */
const BILL_NUMBER_WORD_RE = new RegExp(`\\b(bill|bil|beel)\\s+(?:number|no\\.|nambar|numbar)\\s+(?=(?:${altOf(Object.keys(BILL_REF_NUMBERS))})\\b)`, 'gi');
const BILL_ORDINAL_RE = new RegExp(`\\b(?:the\\s+)?(${altOf(Object.keys(BILL_ORDINALS))})\\s+(?:bill|bil|beel)(?:(?:-|\\s+)?(?:${SUFFIX_ALT}))?\\b`, 'gi');

/**
 * Bill references as speech-to-text writes them in Tamil / Hindi speech: "Bill two-la", "bill twola",
 * "bill one-ukku", "bill onnukku", "bill rendukku", "bill 2 ku", "bill do mein", "bill ek mein",
 * "bill number two", "rendavadhu bill", "doosra bill" -> "bill N" (digits), which segment.ts reads
 * as a bill command, never as a quantity or part of an item name. Only right after "bill" (or an
 * ordinal right before it); "two-la" anywhere else is left alone.
 */
export function normaliseBillRefs(text: string): string {
  return text
    .replace(BILL_ORDINAL_RE, (_m, o: string) => `bill ${BILL_ORDINALS[o.toLowerCase()] as number}`)
    .replace(BILL_SUFFIX_RE, (_m, b: string, sp: string, n: string) => `${/^bil/i.test(b) ? b : 'bill'}${sp}${BILL_REF_NUMBERS[n.toLowerCase()] as number}`)
    .replace(BILL_NUMBER_WORD_RE, (_m, b: string) => `${b} `);
}

// ---------------------------------------------------------------------------------------------
// 3. Order-code digit runs
// ---------------------------------------------------------------------------------------------

const ZERO_WORDS = new Set(['zero', 'oh', 'poojyam', 'pujyam', 'poojiyam', 'shunya', 'sunya', 'shoonya']);
/** Words that make a nearby 4-digit run an order code. */
const ORDER_CONTEXT = new Set([
  'order', 'orders', 'ready', 'redy', 'redi', 'rdy', 'tayar', 'thayar', 'tayyar', 'pickup', 'pikup', 'picup', 'pick', 'code', 'collect',
]);
const CONTEXT_WINDOW = 2;

const core = (tok: string): string => tok.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/** The digits a token contributes to a code run, or null when it is not a digit token. */
function digitsOf(c: string): string | null {
  if (/^\d{1,3}$/.test(c)) return c;
  if (/^\d{1,3}(?:[-,]\d{1,3})+$/.test(c)) return c.replace(/\D/g, '');
  if (ZERO_WORDS.has(c)) return '0';
  const n = c === 'do' ? 2 : NUMBER_WORDS[c];
  return n !== undefined && Number.isInteger(n) && n >= 1 && n <= 9 ? String(n) : null;
}

export function joinOrderCodes(text: string): string {
  const parts = text.split(/(\s+)/); // words at even indices, whitespace at odd
  const words: { i: number; tok: string; c: string }[] = [];
  for (let i = 0; i < parts.length; i += 2) if (parts[i]) words.push({ i, tok: parts[i] as string, c: core(parts[i] as string) });
  const isContext = (k: number): boolean => ORDER_CONTEXT.has(words[k]?.c ?? '');

  let w = 0;
  while (w < words.length) {
    if (digitsOf((words[w] as (typeof words)[number]).c) === null) {
      w++;
      continue;
    }
    // Maximal run of digit tokens; a sentence stop (. ? ! ;) after a token ends the run.
    let end = w;
    let digits = '';
    for (let k = w; k < words.length; k++) {
      const d = digitsOf((words[k] as (typeof words)[number]).c);
      if (d === null) break;
      digits += d;
      end = k;
      if (/[.?!;]$/.test((words[k] as (typeof words)[number]).tok)) break;
    }
    // "order 4 8 2 1 do": a trailing "do" is the verb "give", not a fifth digit.
    while (digits.length > 4 && end > w && (words[end] as (typeof words)[number]).c === 'do') {
      end--;
      digits = digits.slice(0, -1);
    }
    const runEnd = end;
    let start = w;
    // "Bill 2, 4 8 2 1 pickup": the bill number runs into the code. Keep the 4 digits next to the
    // context word: drop leading tokens when the context word follows, trailing ones when it precedes.
    if (digits.length > 4) {
      const dig = (k: number): string => digitsOf((words[k] as (typeof words)[number]).c) ?? '';
      let after = false;
      let before = false;
      for (let k = 1; k <= CONTEXT_WINDOW; k++) {
        if (isContext(end + k)) after = true;
        if (isContext(w - k)) before = true;
      }
      if (after) {
        while (digits.length > 4 && start < end) {
          digits = digits.slice(dig(start).length);
          start++;
        }
      } else if (before) {
        while (digits.length > 4 && end > start) {
          digits = digits.slice(0, digits.length - dig(end).length);
          end--;
        }
      }
    }
    if (end > start && digits.length === 4) {
      let near = false;
      for (let k = 1; k <= CONTEXT_WINDOW; k++) if (isContext(start - k) || isContext(end + k)) near = true;
      if (near) {
        const first = words[start] as (typeof words)[number];
        const last = words[end] as (typeof words)[number];
        const lead = /^[^\p{L}\p{N}]*/u.exec(first.tok)?.[0] ?? '';
        const trail = /[^\p{L}\p{N}]*$/u.exec(last.tok)?.[0] ?? '';
        parts[first.i] = `${lead}${digits}${trail}`;
        for (let p = first.i + 1; p <= last.i; p++) parts[p] = '';
      }
    }
    w = runEnd + 1;
  }
  return parts.join('');
}

// ---------------------------------------------------------------------------------------------
// 4. Word repairs: fused number word, stray leading vowel (try both, keep the higher score)
// ---------------------------------------------------------------------------------------------

const FUSED_NUMBER = /^(oru|ek|rendu|do|moonu|teen)([a-z]{4,})$/;
const STRAY_VOWEL = /^([aeiou])([a-z]{3,})$/;
/** A repair must beat the untouched word by this much, and reach REPAIR_MIN, to be applied. */
const REPAIR_MARGIN = 0.1;
const REPAIR_MIN = 0.5;

function repairWord(c: string, score: ((phrase: string) => number) | undefined): string | null {
  if (!/^[a-z]+$/.test(c)) return null;
  if (parseNumberToken(c) !== null || isUnitWord(c) || isSizeWord(c) || isFillerWord(c)) return null;
  // "udhaari" must not become "dhaari" (Dairy Milk), nor "apparam" "pparam": they are commands.
  if (isCreditVocabulary(c) || isRemoveVocabulary(c)) return null;

  const stray = STRAY_VOWEL.exec(c);
  // "achhotaa" style: a size word behind one stray vowel needs no matcher.
  if (stray && isSizeWord(stray[2] as string)) return stray[2] as string;
  if (!score) return null;

  const whole = score(c);
  let best: { text: string; s: number } | null = null;
  const consider = (text: string, phrase: string): void => {
    const s = score(phrase);
    if (s >= REPAIR_MIN && s >= whole + REPAIR_MARGIN && (!best || s > best.s)) best = { text, s };
  };
  const fused = FUSED_NUMBER.exec(c);
  if (fused) consider(`${fused[1] as string} ${fused[2] as string}`, fused[2] as string);
  if (stray) consider(stray[2] as string, stray[2] as string);
  return (best as { text: string; s: number } | null)?.text ?? null;
}

export function repairWords(text: string, score?: (phrase: string) => number): string {
  const parts = text.split(/(\s+)/);
  for (let i = 0; i < parts.length; i += 2) {
    const tok = parts[i] as string;
    if (!tok) continue;
    const m = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(tok);
    if (!m) continue;
    const fixed = repairWord((m[2] as string).toLowerCase(), score);
    if (fixed !== null) parts[i] = `${m[1] as string}${fixed}${m[3] as string}`;
  }
  return parts.join('');
}

// ---------------------------------------------------------------------------------------------

export function prenormalise(raw: string, opts: PrenormaliseOptions = {}): PrenormaliseResult {
  const changes: string[] = [];
  const step = (name: string, before: string, after: string): string => {
    if (after !== before) changes.push(name);
    return after;
  };
  const native_script = /[ऀ-ॿ஀-௿]/.test(raw);
  let s = raw;
  s = step('native_script', s, romaniseNativeScript(s));
  s = step('bill_homophone', s, fixBillHomophones(s));
  s = step('bill_suffix', s, normaliseBillRefs(s));
  s = step('order_code', s, joinOrderCodes(s));
  s = step('word_repair', s, repairWords(s, opts.score));
  return { text: s.replace(/[ \t]+/g, ' ').trim(), raw, changes, native_script };
}
