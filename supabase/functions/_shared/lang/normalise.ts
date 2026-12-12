// Text normalisation for the language core (task 1C).
//
// `normalisePhrase(text)` is used on BOTH spoken chunks and alias phrases so they compare equal.
// `parseChunk(raw)` turns one spoken item chunk into the ItemChunk contract.
//
// Design notes (context rules, because Tamil/Hindi/English words collide):
//  - "do" is a number (2) only when the next word is a unit ("do kilo") or when it opens the phrase
//    and is directly followed by a content word ("do Maggi"). Elsewhere ("Maggi do", "do you have")
//    it is the verb "give" and is dropped as a filler.
//  - "sava" (1.25) is a number only before a unit ("sava kilo").
//  - Single-letter / short units ("g", "gm", "l", "pc") are units only right after a number, so that
//    "Parle-G" keeps its "g".
//  - Fillers ("wala", "please", "kudunga", "konjam", …) and customer question words
//    ("irukka", "hai kya", "how much", …) are dropped; they carry no product information.
//  - Sizes: chhota/chinna/small → 'smallest', bada/periya/big → 'largest' (kept in `normalised`,
//    removed from `product_phrase`).
import type { ItemChunk, ParsedQuantity, SizeHint } from '../contracts/lang.ts';
import type { Language, Unit } from '../contracts/types.ts';
import { isAmbiguousNumberWord, parseAmbiguousNumber, parseNumberToken } from './numbers.ts';

/** Units recognised anywhere. */
const UNIT_WORDS: Readonly<Record<string, Unit>> = {
  kilo: 'kg', kilos: 'kg', kg: 'kg', kgs: 'kg', kilogram: 'kg', kilograms: 'kg',
  gram: 'g', grams: 'g', gms: 'g', gramme: 'g',
  litre: 'l', litres: 'l', liter: 'l', liters: 'l', ltr: 'l', ltrs: 'l', lit: 'l', lt: 'l',
  ml: 'ml', millilitre: 'ml', milliliter: 'ml', millilitres: 'ml', milliliters: 'ml', mililitre: 'ml',
  packet: 'pcs', packets: 'pcs', paaket: 'pcs', paket: 'pcs', pack: 'pcs', packs: 'pcs', pkt: 'pcs', pkts: 'pcs',
  pcs: 'pcs', piece: 'pcs', pieces: 'pcs', dabba: 'pcs', dabbe: 'pcs', dabbas: 'pcs',
  // reliability fix 4: "dus peti" (ten boxes)
  peti: 'pcs', petti: 'pcs', petis: 'pcs', box: 'pcs', boxes: 'pcs',
};

/** Short units that only count directly after a number. */
const AFTER_NUMBER_UNITS: Readonly<Record<string, Unit>> = { g: 'g', gm: 'g', l: 'l', pc: 'pcs' };

const SIZE_WORDS: Readonly<Record<string, SizeHint>> = {
  chhota: 'smallest', chota: 'smallest', cota: 'smallest', chhoti: 'smallest', choti: 'smallest',
  achhota: 'smallest', chotta: 'smallest', chhotu: 'smallest',
  chinna: 'smallest', sinna: 'smallest', sinnadhu: 'smallest', chinnadhu: 'smallest',
  small: 'smallest', smallest: 'smallest', mini: 'smallest',
  bada: 'largest', badaa: 'largest', badi: 'largest', periya: 'largest', peria: 'largest', periyadhu: 'largest', big: 'largest',
  large: 'largest', largest: 'largest', biggest: 'largest',
};

/** Words dropped from item chunks. See file header. */
const FILLER_LIST = [
  // connectors / politeness
  'wala', 'vala', 'waala', 'walla', 'wale', 'vaala', 'please', 'pls', 'plz', 'and', 'aur', 'um', 'uh', 'ah',
  'hmm', 'hm', 'er', 'ok', 'okay', 'also', 'matrum', 'mattrum', 'then',
  'konjam', 'sir', 'anna', 'bhaiya', 'bhai', 'anne', 'the', 'a', 'an', 'of',
  // give/want verbs ("do" is only a filler when it is not a number)
  'do', 'kudunga', 'kodunga', 'kodu', 'kudu', 'koduthu', 'dena', 'dijiye', 'dijie', 'deejiye', 'de', 'give', 'me',
  'i', 'want', 'need', 'get', 'venum', 'venumaa', 'vendum', 'chahiye', 'add', 'some',
  // "do it" verb endings ("add pannikko", "close panniru", "kar do"): never part of a product name
  'pannu', 'pannunga', 'pannungo', 'panniru', 'pannirunga', 'pannidu', 'pannidunga', 'pannidungo', 'pannikko', 'pannikka', 'pannikkavo', 'pannikonga', 'panniko', 'pannirukken', 'panniten', 'pannitten', 'panniyachu', 'pannirlam', 'pannalam', 'seyyu', 'seiyu', 'karo', 'kardo', 'kariye', 'kijiye', 'kijie', 'kardijiye',
  // customer questions: "Fortune oil irukka?", "Surf hai kya", "how much is Surf"
  'irukka', 'irukkaa', 'iruka', 'irukku', 'iruku', 'irika', 'irikka', 'irukkuma', 'hai', 'hain', 'kya', 'kaya',
  'how', 'much', 'price', 'rate', 'enna', 'evlo', 'evvalavu', 'kitna', 'kitne', 'available', 'is', 'there', 'any',
  'you', 'have', 'what',
  // reliability fixes (production log): "Bill two-la vandhu adhe maadhiri Britannia fifty fifty one
  // add pannikkonga", "… one ad" (= add), "add pannippom", "update pannikko", "pathu quantity"
  'vandhu', 'adhe', 'athe', 'adhey', 'maadhiri', 'madhiri', 'mathiri', 'maathiri', 'ad', 'pannikkonga', 'pannippom',
  'pannuvom', 'pannalaam', 'update', 'updated', 'quantity', 'quantities', 'qty', 'nos',
];
const FILLERS: ReadonlySet<string> = new Set(FILLER_LIST);

/**
 * Fillers only at the edge of a phrase: a stray "to" / "for" (often a misheard bill number) or a
 * case marker ("Surf ku", "cart la") must never become a product phrase, but inside a phrase
 * ("tata ka namak") the word is kept so alias phrases still compare equal.
 */
const EDGE_FILLERS: ReadonlySet<string> = new Set(['to', 'too', 'for', 'la', 'ku', 'ka', 'ki', 'ko']);

export function isFillerWord(w: string): boolean {
  return FILLERS.has(w);
}
export function isUnitWord(w: string | undefined, afterNumber = false): boolean {
  if (w === undefined) return false;
  return w in UNIT_WORDS || (afterNumber && w in AFTER_NUMBER_UNITS);
}
export function isSizeWord(w: string): boolean {
  return w in SIZE_WORDS;
}

export type Tok =
  | { k: 'num'; v: number }
  | { k: 'unit'; u: Unit }
  | { k: 'size'; s: SizeHint }
  | { k: 'word'; w: string };

/** Lowercase, split digit/letter glue ("500g"), strip punctuation, return word tokens. */
export function tokenize(text: string): string[] {
  let s = text.normalize('NFKC').toLowerCase();
  s = s.replace(/&/g, ' and ');
  s = s.replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  s = s.replace(/kilo[\s-]+gram(s?)/g, 'kilogram$1').replace(/milli[\s-]+(li|l)(tre|ter)(s?)/g, 'millilitre$3');
  s = s.replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2');
  s = s.replace(/[^a-z0-9\s./¼-¾ऀ-෿]/g, ' ');
  const out: string[] = [];
  for (const part of s.split(/\s+/)) {
    if (!part) continue;
    if (/^\d+([./]\d+)?$/.test(part) || /^[¼-¾]$/.test(part)) {
      out.push(part);
      continue;
    }
    for (const sub of part.split(/[./]+/)) if (sub) out.push(sub);
  }
  return out;
}

function nextMeaningful(raw: string[], from: number): string | undefined {
  for (let i = from; i < raw.length; i++) {
    const w = raw[i] as string;
    if (!FILLERS.has(w)) return w;
  }
  return undefined;
}

/** Tens words ("twenty", "irupathu", "bees") whose value a following 1..9 word adds to. */
const isTensWord = (w: string): boolean => {
  const v = parseNumberToken(w);
  return v !== null && !/^\d/.test(w) && v >= 20 && v <= 90 && v % 10 === 0;
};
/** Unit words ("five", "anju", "paanch") that complete a tens word: "twenty five" = 25. */
const isOneToNineWord = (w: string): boolean => {
  const v = parseNumberToken(w);
  return v !== null && !/^\d/.test(w) && Number.isInteger(v) && v >= 1 && v <= 9;
};

const HUNDRED_WORDS: ReadonlySet<string> = new Set(['hundred', 'nooru', 'nuru', 'sau']);

/** Tokens of a phrase plus the indices that start a new comma / semicolon part ("twenty, five"). */
function tokenizeParts(text: string): { raw: string[]; starts: Set<number> } {
  const raw: string[] = [];
  const starts = new Set<number>();
  for (const part of text.replace(/(\d),(?=\d{3}(?!\d))/g, '$1').split(/[,;]+/)) {
    starts.add(raw.length);
    raw.push(...tokenize(part));
  }
  return { raw, starts };
}

/** Tokenise and classify a phrase. Idempotent: analyse(format(analyse(x))) gives the same tokens. */
export function analyse(text: string): Tok[] {
  const { raw, starts } = tokenizeParts(text);
  const out: Tok[] = [];
  /** Index in `raw` of the tens word that made the last number token, or -1. */
  let tensAt = -1;
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i] as string;
    const prev = out[out.length - 1];

    let n = parseNumberToken(w);
    if (n === null && isAmbiguousNumberWord(w)) {
      const nextAny = raw[i + 1];
      const next = nextMeaningful(raw, i + 1);
      if (isUnitWord(next)) {
        n = parseAmbiguousNumber(w);
      } else if (w === 'do' && out.length === 0 && nextAny !== undefined && !FILLERS.has(nextAny)) {
        n = 2;
      }
    }
    if (n !== null) {
      // Compound number: a tens word right before a 1..9 word ("twenty five", "irupathu anju") is
      // their sum. Not across a comma ("twenty, five"), and "fifty fifty" stays two numbers.
      const compound = prev && prev.k === 'num' && tensAt === i - 1 && !starts.has(i) && isOneToNineWord(w);
      // "three hundred" / "rendu nooru" / "do sau" = 300 / 200, not 3 then 100.
      const hundreds = prev && prev.k === 'num' && HUNDRED_WORDS.has(w) && !starts.has(i) && i > 0 && isOneToNineWord(raw[i - 1] as string);
      tensAt = -1;
      if (compound) prev.v += n;
      else if (hundreds) prev.v *= 100;
      else if (prev && prev.k === 'num' && n < 1 && Number.isInteger(prev.v)) prev.v += n;
      else {
        out.push({ k: 'num', v: n });
        if (isTensWord(w)) tensAt = i;
      }
      continue;
    }
    tensAt = -1;

    const u = UNIT_WORDS[w] ?? (prev?.k === 'num' ? AFTER_NUMBER_UNITS[w] : undefined);
    if (u) {
      out.push({ k: 'unit', u });
      continue;
    }
    const size = SIZE_WORDS[w];
    if (size) {
      out.push({ k: 'size', s: size });
      continue;
    }
    if (FILLERS.has(w)) continue;
    out.push({ k: 'word', w });
  }
  const isEdge = (t: Tok | undefined): boolean => t !== undefined && t.k === 'word' && EDGE_FILLERS.has(t.w);
  while (isEdge(out[0])) out.shift();
  while (isEdge(out[out.length - 1])) out.pop();
  return out;
}

function tokText(t: Tok): string {
  switch (t.k) {
    case 'num':
      return String(t.v);
    case 'unit':
      return t.u;
    case 'size':
      return t.s;
    case 'word':
      return t.w;
  }
}

/**
 * Canonical comparable form: lowercase, punctuation/fillers stripped, number words → digits, units
 * canonical, sizes → 'smallest'/'largest'. Used on utterance chunks and on alias phrases.
 */
export function normalisePhrase(text: string): string {
  return analyse(text).map(tokText).join(' ');
}

/** The product-naming words of a phrase (quantity / unit / size words removed). */
export function productWords(text: string): string[] {
  const toks = analyse(text);
  const words: string[] = [];
  for (const t of toks) if (t.k === 'word') words.push(t.w);
  return words;
}

/** Normalised phrase with numbers and units removed but size words kept ("smallest surf"). */
export function phraseWithSize(text: string): string {
  return analyse(text)
    .filter((t) => t.k === 'word' || t.k === 'size')
    .map(tokText)
    .join(' ');
}

const TA_MARKERS = new Set([
  'onnu', 'oru', 'rendu', 'randu', 'irandu', 'moonu', 'naalu', 'anju', 'aaru', 'ezhu', 'ettu', 'pathu', 'arai', 'kaal',
  'sakkarai', 'sakare', 'ennai', 'paruppu', 'uppu', 'arisi', 'paal', 'irukka', 'iruka', 'irika', 'venum',
  'chinna', 'periya', 'kodunga', 'kudunga', 'konjam', 'matrum', 'mudinjathu', 'enna', 'evlo',
]);
const HI_MARKERS = new Set([
  'ek', 'do', 'teen', 'chaar', 'paanch', 'saat', 'aath', 'nau', 'das', 'aadha', 'dedh', 'dhai', 'paav', 'sava',
  'cheeni', 'chini', 'doodh', 'namak', 'chawal', 'aata', 'tel', 'chhota', 'chota', 'bada', 'laal', 'hai', 'kya', 'aur',
  'dena', 'chahiye', 'kitna', 'karo', 'band', 'wala',
]);
const EN_MARKERS = new Set([
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'half', 'quarter', 'litre', 'liter',
  'kilo', 'oil', 'milk', 'sugar', 'rice', 'salt', 'small', 'big', 'large', 'packet', 'please', 'how', 'much', 'price',
]);

function guessLanguage(words: string[]): Language | null {
  let ta = 0;
  let hi = 0;
  let en = 0;
  for (const w of words) {
    if (TA_MARKERS.has(w)) ta++;
    if (HI_MARKERS.has(w)) hi++;
    if (EN_MARKERS.has(w)) en++;
  }
  if (ta === 0 && hi === 0 && en === 0) return null;
  if (ta >= hi && ta >= en && ta > 0) return 'ta';
  if (hi >= en && hi > 0) return 'hi';
  return en > 0 ? 'en' : null;
}

const MEASURE_UNITS: ReadonlySet<Unit> = new Set(['kg', 'g', 'l', 'ml']);

/** Parse one spoken item chunk into the ItemChunk contract. */
export function parseChunk(raw: string): ItemChunk {
  const toks = analyse(raw);
  const nus: { v: number; unit: Unit | null; consumedUnit: boolean }[] = [];
  const usedUnitIdx = new Set<number>();
  toks.forEach((t, i) => {
    if (t.k !== 'num') return;
    const nxt = toks[i + 1];
    if (nxt && nxt.k === 'unit') {
      usedUnitIdx.add(i + 1);
      nus.push({ v: t.v, unit: nxt.u, consumedUnit: true });
    } else {
      nus.push({ v: t.v, unit: null, consumedUnit: false });
    }
  });

  const count = nus.find((n) => n.unit === null || n.unit === 'pcs');
  const measure = nus.find((n) => n.unit !== null && MEASURE_UNITS.has(n.unit));
  let quantity: ParsedQuantity;
  if (count) quantity = { value: count.v, unit: count.unit, explicit: true };
  else if (measure && measure.unit) quantity = { value: measure.v, unit: measure.unit, explicit: true };
  else {
    const lone = toks.find((t, i) => t.k === 'unit' && !usedUnitIdx.has(i));
    quantity = lone && lone.k === 'unit' ? { value: 1, unit: lone.u, explicit: false } : { value: 1, unit: null, explicit: false };
  }
  const pack_size = measure && measure.unit ? { value: measure.v, unit: measure.unit } : null;
  const sizeTok = toks.find((t) => t.k === 'size');
  const words = toks.filter((t): t is Extract<Tok, { k: 'word' }> => t.k === 'word').map((t) => t.w);

  return {
    raw,
    normalised: toks.map(tokText).join(' '),
    product_phrase: words.join(' '),
    quantity,
    size_hint: sizeTok && sizeTok.k === 'size' ? sizeTok.s : null,
    pack_size,
    language: guessLanguage(tokenize(raw)),
  };
}
