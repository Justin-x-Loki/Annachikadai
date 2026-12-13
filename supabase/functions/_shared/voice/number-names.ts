// Reliability fix 1: items whose NAME holds numbers ("Britannia 50-50", "5 Star", "7 Up", "Maggi 2
// Minute"). Production log: "Bill two Britannia fifty fifty rendu." became 50 x Good Day Cashew,
// because "fifty fifty" was read as a quantity and the brand-only alias "britannia" (= Good Day)
// was then an exact, locked hit.
//
// Rules (every mode: counter, scan stock, scan bill):
//  - number words right next to a name word, where a catalogue item's name holds that number pattern
//    ("britannia" + 50 50 = "Britannia 50-50"), are part of the NAME: the chunk is matched as that
//    item's name and those numbers are never a quantity;
//  - a separate number after (or before) the name is the quantity ("… fifty fifty rendu" = 2,
//    "… fifty fifty one" = 1); two different leftover numbers are a doubt (never written);
//  - other words left over that are not filler ("maska chaska") keep the item as the best candidate
//    but never lock it: the owner is asked;
//  - a doubled number ("fifty fifty", "50 50") that no item name holds is NEVER a quantity (the
//    caller marks the segment so it is asked about, see segments.ts).
import type { ItemChunk } from '../contracts/lang.ts';
import type { Alias, CatalogueItem } from '../contracts/types.ts';
import { consonantSkeleton, matchSegment, phoneticKey } from '../lang/match.ts';
import { analyse, isFillerWord, isSizeWord, isUnitWord, parseChunk, tokenize } from '../lang/normalise.ts';
import { parseNumberToken } from '../lang/numbers.ts';
import { CURRENCY_WORDS, PRICE_WORDS } from '../lang/owner-phrases.ts';

const stripPack = (name: string): string => name.replace(/\s*\d+(\.\d+)?\s*(kg|g|gm|l|ltr|litre|liter|ml|pcs)\s*$/i, '').trim();

interface NumberedName {
  item: CatalogueItem;
  /** Name tokens (pack size stripped): words as phonetic keys, numbers as values. */
  toks: ({ k: 'w'; key: string } | { k: 'n'; v: number })[];
  /** Start / end (exclusive) of the number run in toks. */
  runStart: number;
  runEnd: number;
  /** The name as the matcher's implicit alias phrase ("britannia 50 50"). */
  phrase: string;
}

const cache = new WeakMap<CatalogueItem[], NumberedName[]>();

/** Items whose name (pack size stripped) holds a run of numbers next to a word. */
export function numberedNames(catalogue: CatalogueItem[]): NumberedName[] {
  const hit = cache.get(catalogue);
  if (hit) return hit;
  const out: NumberedName[] = [];
  for (const item of catalogue) {
    const toks = analyse(stripPack(item.name));
    const k = toks.findIndex((t) => t.k === 'num');
    if (k < 0) continue;
    let end = k;
    while (toks[end]?.k === 'num') end++;
    // "Surf Excel 1 kg Pouch": a number with a unit is a size, not a name.
    if (toks[end]?.k === 'unit') continue;
    const mapped = toks.flatMap((t): NumberedName['toks'] => (t.k === 'num' ? [{ k: 'n', v: t.v }] : t.k === 'word' ? [{ k: 'w', key: phoneticKey(t.w) }] : []));
    if (!mapped.some((t) => t.k === 'w')) continue;
    // Positions in `mapped` (units / sizes dropped before the run shift nothing in practice).
    const runStart = mapped.findIndex((t) => t.k === 'n');
    let runEnd = runStart;
    while (mapped[runEnd]?.k === 'n') runEnd++;
    const phrase = toks.map((t) => (t.k === 'num' ? String(t.v) : t.k === 'word' ? t.w : '')).filter(Boolean).join(' ');
    out.push({ item, toks: mapped, runStart, runEnd, phrase });
  }
  cache.set(catalogue, out);
  return out;
}

/** Same word by sound, or one a clear prefix of the other ("britain" ~ "britannia"), or the same skeleton. */
export function wordLike(spokenKey: string, nameKey: string): boolean {
  if (!spokenKey || !nameKey) return false;
  if (spokenKey === nameKey) return true;
  const [a, b] = spokenKey.length <= nameKey.length ? [spokenKey, nameKey] : [nameKey, spokenKey];
  if (a.length >= 4 && b.startsWith(a)) return true;
  let common = 0;
  while (common < a.length && a[common] === b[common]) common++;
  if (common >= 5) return true;
  const sa = consonantSkeleton(spokenKey);
  return sa.length >= 4 && sa === consonantSkeleton(nameKey);
}

type SpokenTok = { k: 'w'; key: string; raw: string } | { k: 'n'; v: number; raw: string } | { k: 'f'; raw: string };

/** Spoken words this short ("e" from "Britain-e") never break the link between a name word and its number. */
const JUNK_LEN = 2;

/** One token per spoken word, numbers read ONE word at a time: "fifty fifty one" is 50 50 1, never 50 51. */
function spokenTokens(raw: string): SpokenTok[] {
  return tokenize(raw).map((w): SpokenTok => {
    const v = parseNumberToken(w);
    if (v !== null) return { k: 'n', v, raw: w };
    if (isFillerWord(w) || CURRENCY_WORDS.has(w) || PRICE_WORDS.has(w)) return { k: 'f', raw: w };
    return { k: 'w', key: phoneticKey(w), raw: w };
  });
}

export interface NumberNamed {
  item: CatalogueItem;
  /** The chunk to match: product_phrase = the item's name, quantity = the leftover number. */
  chunk: ItemChunk;
  /** Words left over that are not filler and not part of the name ("maska chaska"): not certain. */
  extra: string[];
  /** Two different leftover numbers: the quantity is not trustworthy. */
  doubt: boolean;
}

/**
 * The item a chunk names by a number-holding name, or null. Several items with the same pattern
 * ("Britannia 50-50" and "Parle 50-50"): the one with more of its name words said; still a tie ->
 * null (the ordinary matcher and its question decide).
 */
export function findNumberNamed(chunk: ItemChunk, catalogue: CatalogueItem[], aliases: Alias[]): NumberNamed | null {
  const named = numberedNames(catalogue);
  if (named.length === 0) return null;
  const spoken = spokenTokens(chunk.raw);
  if (!spoken.some((t) => t.k === 'n')) return null;

  const hits: { n: NumberedName; used: Set<number>; matched: number }[] = [];
  for (const n of named) {
    const run = n.toks.slice(n.runStart, n.runEnd).map((t) => (t.k === 'n' ? t.v : NaN));
    for (let s = 0; s + run.length <= spoken.length; s++) {
      if (!run.every((v, j) => { const t = spoken[s + j]; return t !== undefined && t.k === 'n' && t.v === v; })) continue;
      const used = new Set<number>();
      for (let j = 0; j < run.length; j++) used.add(s + j);
      // The name word nearest the run, on the side(s) where the item's name has words.
      let anchored = false;
      const before = n.toks[n.runStart - 1];
      if (before && before.k === 'w') {
        for (let p = s - 1; p >= 0; p--) {
          const t = spoken[p] as SpokenTok;
          if (t.k === 'n') break;
          // A short name word ("Up" of "7 Up") counts when it is exactly that word.
          if (t.k === 'f' || (t.key.length <= JUNK_LEN && t.key !== before.key)) continue;
          if (wordLike(t.key, before.key)) {
            used.add(p);
            anchored = true;
          }
          break;
        }
      }
      const after = n.toks[n.runEnd];
      if (!anchored && after && after.k === 'w') {
        for (let p = s + run.length; p < spoken.length; p++) {
          const t = spoken[p] as SpokenTok;
          if (t.k === 'n') break;
          // A short name word ("Up" of "7 Up") counts when it is exactly that word.
          if (t.k === 'f' || (t.key.length <= JUNK_LEN && t.key !== after.key)) continue;
          if (wordLike(t.key, after.key)) {
            used.add(p);
            anchored = true;
          }
          break;
        }
      }
      if (!anchored) continue;
      // Every other spoken word that is one of the name's words ("Britannia 50-50 Maska Chaska").
      const nameKeys = n.toks.flatMap((t) => (t.k === 'w' ? [t.key] : []));
      spoken.forEach((t, p) => {
        if (t.k === 'w' && !used.has(p) && nameKeys.some((k) => wordLike(t.key, k))) used.add(p);
      });
      hits.push({ n, used, matched: [...used].filter((p) => spoken[p]?.k === 'w').length });
      break;
    }
  }
  if (hits.length === 0) return null;
  hits.sort((a, b) => b.matched - a.matched);
  if (hits.length > 1 && hits[0]!.matched === hits[1]!.matched && hits[0]!.n.item.product_id !== hits[1]!.n.item.product_id) return null;
  const best = hits[0]!;

  // What is left: numbers (the quantity), units / sizes, and words that are not the name.
  const leftover: string[] = [];
  const extra: string[] = [];
  spoken.forEach((t, p) => {
    if (best.used.has(p) || t.k === 'f') return;
    leftover.push(t.raw);
    if (t.k === 'w' && t.key.length > JUNK_LEN && !isUnitWord(t.raw, true) && !isSizeWord(t.raw)) extra.push(t.raw);
  });
  // Two products in one chunk ("Maggi Britannia fifty fifty"): a leftover word that locks another
  // item is never dropped silently: no rewrite, the ordinary path asks.
  if (extra.length) {
    const other = matchSegment(parseChunk(extra.join(' ')), catalogue, aliases, { limit: 1 })[0];
    if (other?.locked && other.product_id !== best.n.item.product_id) return null;
  }
  const restRaw = leftover.filter((w) => !extra.includes(w)).join(' ');
  const rest = parseChunk(restRaw);
  // "… fifty fifty, one, two": two different counts left = doubt. A compound ("twenty five") is one
  // number, and a pack size ("100 gram") is not a count.
  const toks = analyse(restRaw);
  const counts = toks.flatMap((t, i) => {
    const u = toks[i + 1];
    return t.k === 'num' && !(u && u.k === 'unit' && u.u !== 'pcs') ? [t.v] : [];
  });
  const doubt = new Set(counts).size > 1;
  const quantity = doubt ? { ...rest.quantity, explicit: false } : rest.quantity;
  const out: ItemChunk = {
    ...rest,
    raw: chunk.raw,
    product_phrase: best.n.phrase,
    normalised: [best.n.phrase, rest.normalised].filter(Boolean).join(' '),
    quantity,
    language: chunk.language,
  };
  return { item: best.n.item, chunk: out, extra, doubt };
}

/** The same number said twice in a row in a chunk ("fifty fifty", "50 50", "50-50"). */
export function hasDoubledNumber(raw: string): boolean {
  const toks = spokenTokens(raw);
  for (let i = 1; i < toks.length; i++) {
    const a = toks[i - 1] as SpokenTok;
    const b = toks[i] as SpokenTok;
    if (a.k === 'n' && b.k === 'n' && a.v === b.v) return true;
  }
  return false;
}
