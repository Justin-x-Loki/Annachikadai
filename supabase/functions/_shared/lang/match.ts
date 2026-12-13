// Catalogue matcher (task 1C): ItemChunk → top-5 Candidates.
//
// API
//   buildMatcher(catalogue, aliases) → { match(chunk, opts?) }   build once per catalogue, reuse.
//   matchSegment(chunk, catalogue, aliases, opts?)               convenience wrapper; memoises the
//                                                                 matcher by (catalogue, aliases)
//                                                                 array identity (WeakMap), so 2A can
//                                                                 cache per shop and pass the same arrays.
//   resolveLineQuantity(chunk, item) → { qty, unit }             turns the spoken quantity into a bill
//                                                                 line quantity for a matched item.
//
// Order of evidence: exact alias (literal, then phonetic) → prefix alias → fuse.js word-level fuzzy
// over name/brand/category/alias words (phonetic keys). Shop aliases beat global ones. Then unit
// compatibility, spoken pack size and size hints are applied per product family, then ambiguity is capped.
//
// Score calibration: unambiguous exact alias ≥ 0.92; fuzzy ≤ 0.88; ambiguous (several packs/products
// tie, no size spoken) is capped at 0.70 so callers show choice chips; nonsense → [] .
import Fuse from 'fuse.js';

import type { ItemChunk, Candidate, MatchSource } from '../contracts/lang.ts';
import type { Alias, CatalogueItem, Unit } from '../contracts/types.ts';
import { analyse, normalisePhrase, phraseWithSize, productWords } from './normalise.ts';
import { romaniseNativeScript } from './prenormalise.ts';

export interface MatchOptions {
  /** Max candidates (default 5). */
  limit?: number;
  /** Drop candidates below this score (default 0.2). */
  minScore?: number;
}

export interface Matcher {
  match(chunk: ItemChunk, opts?: MatchOptions): Candidate[];
}

const AMBIGUOUS_SCORE = 0.7;
const CAP_WINDOW = 0.05;
const FUZZY_MAX = 0.88;
/** Prefix bonus: "parleji" vs vocabulary "parle" (one is a prefix of the other, >= 4 chars overlap). */
const PREFIX_SIM = 0.7;
const PREFIX_MIN_OVERLAP = 4;
/** Longest glued tail for the alias-prefix rule ("parle" + "ji"). */
const PREFIX_MAX_TAIL = 3;
/** Whole-chunk compact pass (only when the word-level pass finds nothing). */
const COMPACT_MIN_SIM = 0.6;

/** Light phonetic key: collapses spelling variation between Tamil/Hindi/English romanisations and ASR. */
export function phoneticKey(text: string): string {
  return text
    .toLowerCase()
    // Letters, combining marks and digits of any script: non-Latin text is kept, not silently dropped.
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
    .map(phoneticWord)
    .join(' ');
}

function phoneticWord(w: string): string {
  if (/^\d/.test(w)) return w;
  let s = w
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/bh/g, 'b')
    .replace(/ch+/g, 'k')
    .replace(/ck/g, 'k')
    .replace(/c/g, 'k')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/ai|ei|ay|ey/g, 'e')
    .replace(/ie|ee/g, 'i')
    .replace(/oo|ou/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/y$/, 'i');
  s = s.replace(/(.)\1+/g, '$1');
  return s;
}

/**
 * Consonant skeleton of a whole phrase, spaces ignored: the sound classes speech-to-text confuses
 * are one letter (b~p, k~g~c~q, s~z, d~t, v~w), vowels / h / y and doubled letters are dropped, and a
 * trailing "s" ("bikis", "biki's", "pickies") goes. "Milk Biggies", "milk pickies", "milkbikis" and
 * "Milk Bikis" all give "mlkbk". Only a tie-breaker (see SKELETON_MIN): it never overrides a lock.
 */
export function consonantSkeleton(text: string): string {
  let s = text.toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '');
  s = s
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/ch|ck/g, 'k')
    .replace(/th|dh/g, 't')
    .replace(/kh|gh/g, 'k')
    .replace(/bh/g, 'b')
    .replace(/x/g, 'ks')
    .replace(/p/g, 'b')
    .replace(/[gcq]/g, 'k')
    .replace(/z/g, 's')
    .replace(/d/g, 't')
    .replace(/w/g, 'v')
    .replace(/[aeiouyh]/g, '')
    .replace(/(.)\1+/g, '$1');
  return s.replace(/s$/, '');
}
/** Shorter skeletons ("mlk" = milk) match too many things to break a tie. */
const SKELETON_MIN = 5;
/** Score given to the one item whose skeleton equals the spoken phrase's. */
const SKELETON_SCORE = 0.9;

type Dim = 'w' | 'v' | null;
const dimOf = (u: Unit | null | undefined): Dim => (u === 'kg' || u === 'g' ? 'w' : u === 'l' || u === 'ml' ? 'v' : null);
const baseOf = (value: number, u: Unit): number => (u === 'kg' || u === 'l' ? value * 1000 : value);

function packText(item: CatalogueItem): string | null {
  if (item.pack_size === null) return null;
  const u = item.unit === 'l' ? 'L' : item.unit;
  return `${item.pack_size} ${u}`;
}

/** Display label with the pack size: "Surf Excel 500 g". */
export function labelOf(item: CatalogueItem): string {
  const pack = packText(item);
  if (!pack) return item.name;
  // Name already ends with a pack size ("Surf Excel 500 g")?
  if (/\d+(\.\d+)?\s*(kg|g|l|ml|ltr|litre|liter|pcs)\s*$/i.test(item.name)) return item.name;
  return `${item.name} ${pack}`;
}

const stripPack = (name: string): string => name.replace(/\s*\d+(\.\d+)?\s*(kg|g|gm|l|ltr|litre|liter|ml|pcs)\s*$/i, '').trim();

/** Packs of one product share this key ("Surf Excel 500 g" and "Surf Excel 1 kg"). */
export function familyKey(item: CatalogueItem): string {
  return item.pack_size === null ? `loose:${item.product_id}` : `${(item.brand ?? '').toLowerCase()}|${stripPack(item.name).toLowerCase()}`;
}

/** Is this item's pack exactly the size said ("500 g", "half kilo")? */
export function packMatches(item: CatalogueItem, size: { value: number; unit: Unit }): boolean {
  if (item.pack_size === null || !dimOf(size.unit) || dimOf(size.unit) !== dimOf(item.unit)) return false;
  return Math.abs(baseOf(item.pack_size, item.unit) - baseOf(size.value, size.unit)) < 1e-6;
}

interface Entry {
  item: CatalogueItem;
  idx: number;
  family: string;
  /** pack size in base units (g / ml) and its dimension; null for loose or count goods. */
  packBase: number | null;
  dim: Dim;
}

interface Internal {
  idx: number;
  score: number;
  source: MatchSource;
  alias?: string;
  locked: boolean;
}

interface VocabEntry {
  idx: number;
  weight: number;
}

const FIELD_WEIGHT = { name: 1, brand: 1, alias: 0.95, category: 0.8 } as const;

export function buildMatcher(catalogue: CatalogueItem[], aliases: Alias[]): Matcher {
  const entries: Entry[] = catalogue.map((item, idx) => {
    const family = familyKey(item);
    const packBase = item.pack_size !== null && dimOf(item.unit) ? baseOf(item.pack_size, item.unit) : null;
    return { item, idx, family, packBase, dim: dimOf(item.unit) };
  });
  const byProduct = new Map<string, Entry[]>();
  const byFamily = new Map<string, Entry[]>();
  for (const e of entries) {
    byProduct.set(e.item.product_id, [...(byProduct.get(e.item.product_id) ?? []), e]);
    byFamily.set(e.family, [...(byFamily.get(e.family) ?? []), e]);
  }

  // Alias indexes.
  interface AliasRow {
    phrase: string;
    phonetic: string;
    shop: boolean;
    product_id: string;
  }
  const aliasRows: AliasRow[] = [];
  const literal = new Map<string, AliasRow[]>();
  const phonetic = new Map<string, AliasRow[]>();
  // Space-insensitive: ASR often joins brand words ("Surfexcel", "fortuneoil").
  const compact = new Map<string, AliasRow[]>();
  const compactKey = (k: string): string => phoneticKey(k).replace(/ /g, '');
  const aliasWordsByProduct = new Map<string, string[]>();
  const seenAlias = new Set<string>();
  const addAlias = (rawPhrase: string, productId: string, shop: boolean): boolean => {
    // Native-script aliases are romanised exactly like transcripts are (prenormalise.ts), so a
    // Tamil- or Hindi-script alias ("பார்லே ஜி", "चीनी") is an exact hit for the same spoken words.
    const phrase = normalisePhrase(romaniseNativeScript(rawPhrase));
    if (!phrase || seenAlias.has(`${productId}|${shop ? 1 : 0}|${phrase}`)) return false;
    seenAlias.add(`${productId}|${shop ? 1 : 0}|${phrase}`);
    const row: AliasRow = { phrase, phonetic: phoneticKey(phrase), shop, product_id: productId };
    aliasRows.push(row);
    literal.set(phrase, [...(literal.get(phrase) ?? []), row]);
    phonetic.set(row.phonetic, [...(phonetic.get(row.phonetic) ?? []), row]);
    const ck = compactKey(phrase);
    compact.set(ck, [...(compact.get(ck) ?? []), row]);
    return true;
  };
  for (const a of aliases) {
    if (!byProduct.has(a.product_id)) continue;
    if (addAlias(a.phrase, a.product_id, a.shop_id !== null)) {
      aliasWordsByProduct.set(a.product_id, [...(aliasWordsByProduct.get(a.product_id) ?? []), romaniseNativeScript(a.phrase)]);
    }
  }
  // Every product's own name (pack size stripped) is an implicit global alias, so saying the full
  // name ("Fortune rice bran oil one litre") is an exact hit even when nobody wrote that alias.
  for (const e of entries) addAlias(stripPack(e.item.name), e.item.product_id, false);

  // Consonant skeletons: the item's name without its pack size, the name without the brand, and its aliases.
  const skeletons = new Map<string, Set<number>>();
  const addSkeleton = (text: string, idx: number): void => {
    const k = consonantSkeleton(text);
    if (k.length < SKELETON_MIN) return;
    skeletons.set(k, (skeletons.get(k) ?? new Set()).add(idx));
  };
  for (const e of entries) {
    const stem = stripPack(e.item.name);
    addSkeleton(stem, e.idx);
    const brand = (e.item.brand ?? '').toLowerCase();
    if (brand && stem.toLowerCase().startsWith(`${brand} `)) addSkeleton(stem.slice(brand.length + 1), e.idx);
  }
  // Alias words only: "milk packet" is normalised to "milk pcs", and a unit must not sound like a name.
  for (const r of aliasRows) for (const e of byProduct.get(r.product_id) ?? []) addSkeleton(productWords(r.phrase).join(' '), e.idx);

  // Word-level vocabulary for fuse.js.
  const vocab = new Map<string, VocabEntry[]>();
  const addWords = (text: string, idx: number, weight: number): void => {
    for (const t of analyse(text)) {
      if (t.k !== 'word' && t.k !== 'size') continue;
      const w = phoneticWord(t.k === 'word' ? t.w : t.s);
      if (w.length < 2) continue;
      const list = vocab.get(w) ?? [];
      list.push({ idx, weight });
      vocab.set(w, list);
    }
    // Words that analyse() would swallow (e.g. "oil" is fine; units like "g" are skipped on purpose).
  };
  for (const e of entries) {
    addWords(e.item.name, e.idx, FIELD_WEIGHT.name);
    if (e.item.brand) addWords(e.item.brand, e.idx, FIELD_WEIGHT.brand);
    addWords(e.item.category, e.idx, FIELD_WEIGHT.category);
    for (const ap of aliasWordsByProduct.get(e.item.product_id) ?? []) addWords(ap, e.idx, FIELD_WEIGHT.alias);
  }
  const fuse = new Fuse(
    [...vocab.keys()].map((w) => ({ w })),
    { keys: ['w'], includeScore: true, threshold: 0.4, ignoreLocation: true, ignoreFieldNorm: true, minMatchCharLength: 2 },
  );

  const vocabWords = [...vocab.keys()];
  const compactFuse = new Fuse(
    [...compact.keys()].map((k) => ({ k })),
    { keys: ['k'], includeScore: true, threshold: 0.35, ignoreLocation: true, ignoreFieldNorm: true, minMatchCharLength: 3 },
  );

  /** "surfexel", "serfexcel": the whole chunk, spaces removed, against every compact alias key. */
  function compactFuzzy(phrase: string, out: Map<number, Internal>): void {
    const key = compactKey(phrase);
    if (key.length < 5) return;
    for (const r of compactFuse.search(key, { limit: 8 })) {
      const k = r.item.k;
      const lenRatio = Math.min(k.length, key.length) / Math.max(k.length, key.length);
      const sim = (1 - (r.score ?? 1)) * lenRatio;
      if (sim < COMPACT_MIN_SIM) continue;
      for (const row of compact.get(k) ?? []) {
        for (const e of byProduct.get(row.product_id) ?? []) put(out, { idx: e.idx, score: sim * FUZZY_MAX, source: 'fuzzy', locked: false });
      }
    }
  }

  function fuzzy(phraseWords: string[], out: Map<number, Internal>): void {
    const tokens = phraseWords.map(phoneticWord).filter((t) => t.length >= 1);
    if (tokens.length === 0) return;
    const weights = tokens.map((t) => (t.length <= 2 ? 0.3 : 1));
    const total = weights.reduce((a, b) => a + b, 0);
    const acc = new Map<number, number>();
    tokens.forEach((t, ti) => {
      const best = new Map<number, number>();
      const sims = new Map<string, number>();
      if (vocab.has(t)) sims.set(t, 1);
      if (t.length >= 4) {
        for (const r of fuse.search(t, { limit: 25 })) {
          const w = r.item.w;
          const lenRatio = Math.min(w.length, t.length) / Math.max(w.length, t.length);
          const sim = (1 - (r.score ?? 1)) * lenRatio;
          if (sim >= 0.62 && sim > (sims.get(w) ?? 0)) sims.set(w, sim);
        }
        for (const w of vocabWords) {
          if (w === t || Math.min(w.length, t.length) < PREFIX_MIN_OVERLAP) continue;
          if ((w.startsWith(t) || t.startsWith(w)) && (sims.get(w) ?? 0) < PREFIX_SIM) sims.set(w, PREFIX_SIM);
        }
      }
      for (const [w, sim] of sims) {
        for (const ve of vocab.get(w) ?? []) {
          const v = sim * ve.weight;
          if (v > (best.get(ve.idx) ?? 0)) best.set(ve.idx, v);
        }
      }
      for (const [idx, v] of best) acc.set(idx, (acc.get(idx) ?? 0) + v * (weights[ti] as number));
    });
    for (const [idx, sum] of acc) {
      const score = (sum / total) * FUZZY_MAX;
      if (score < 0.15) continue;
      const cur = out.get(idx);
      if (!cur || score > cur.score) out.set(idx, { idx, score, source: 'fuzzy', locked: false });
    }
  }

  function put(out: Map<number, Internal>, c: Internal): void {
    const cur = out.get(c.idx);
    if (!cur || c.score > cur.score) out.set(c.idx, c);
  }

  function exactAlias(keys: string[], out: Map<number, Internal>): boolean {
    for (const pass of ['literal', 'phonetic', 'compact'] as const) {
      for (const key of keys) {
        const rows =
          pass === 'literal' ? literal.get(key) : pass === 'phonetic' ? phonetic.get(phoneticKey(key)) : compact.get(compactKey(key));
        if (!rows || rows.length === 0) continue;
        const shopRows = rows.filter((r) => r.shop);
        const use = shopRows.length > 0 ? shopRows : rows;
        const products = [...new Set(use.map((r) => r.product_id))];
        const single = products.length === 1;
        const shop = shopRows.length > 0;
        const base = single
          ? pass === 'literal'
            ? shop ? 0.99 : 0.95
            : shop ? 0.94 : 0.92
          : pass === 'literal' ? AMBIGUOUS_SCORE : AMBIGUOUS_SCORE - 0.02;
        for (const pid of products) {
          const alias = use.find((r) => r.product_id === pid)?.phrase;
          for (const e of byProduct.get(pid) ?? []) put(out, { idx: e.idx, score: base, source: 'alias_exact', alias, locked: single });
        }
        return true;
      }
    }
    return false;
  }

  function prefixAlias(key: string, out: Map<number, Internal>): void {
    if (key.length < 3) return;
    const ck = compactKey(key);
    for (const r of aliasRows) {
      let score = 0;
      if (r.phrase !== key && r.phrase.startsWith(key)) score = 0.55 + 0.3 * (key.length / r.phrase.length);
      else if (r.phrase.length >= 3 && key.startsWith(r.phrase + ' ')) score = 0.55 + 0.3 * (r.phrase.length / key.length);
      else {
        // ASR glues a short tail onto the alias: "parleji" = alias "parle" + "ji". Compared by sound, spaces ignored.
        const rk = compactKey(r.phrase);
        const tail = ck.length - rk.length;
        if (rk.length >= PREFIX_MIN_OVERLAP && tail >= 1 && tail <= PREFIX_MAX_TAIL && ck.startsWith(rk)) score = 0.55 + 0.3 * (rk.length / ck.length);
      }
      if (score === 0) continue;
      if (r.shop) score += 0.03;
      for (const e of byProduct.get(r.product_id) ?? []) put(out, { idx: e.idx, score, source: 'alias_prefix', alias: r.phrase, locked: false });
    }
  }

  function match(chunk: ItemChunk, opts: MatchOptions = {}): Candidate[] {
    const limit = opts.limit ?? 5;
    const minScore = opts.minScore ?? 0.2;
    const phrase = normalisePhrase(chunk.product_phrase);
    if (!phrase) return [];
    const keys = [...new Set([phrase, phraseWithSize(chunk.normalised)])].filter(Boolean);

    const found = new Map<number, Internal>();
    const hadExact = exactAlias(keys, found);
    if (!hadExact) {
      prefixAlias(phrase, found);
      fuzzy(phrase.split(' '), found);
      if (found.size === 0) compactFuzzy(phrase, found);
    }
    // Tie-breaker by sound: nothing locked, and the phrase's consonant skeleton names exactly one
    // item ("Britannia Milk Pickies", "Milk Biggies" = Britannia Milk Bikis).
    const lockedAlready = [...found.values()].some((c) => c.locked);
    if (!lockedAlready) {
      const hit = skeletons.get(consonantSkeleton(phrase));
      if (hit && hit.size === 1) {
        const idx = [...hit][0] as number;
        const cur = found.get(idx);
        if (cur) {
          cur.score = Math.max(cur.score, SKELETON_SCORE);
          cur.locked = true;
        } else found.set(idx, { idx, score: SKELETON_SCORE, source: 'fuzzy', locked: true });
      }
    }
    if (found.size === 0) return [];

    // Unit compatibility: spoken weight vs volume against the item's dimension.
    const spokenDim: Dim = dimOf(chunk.quantity.unit) ?? dimOf(chunk.pack_size?.unit);
    if (spokenDim) {
      for (const c of found.values()) {
        const d = (entries[c.idx] as Entry).dim;
        if (d !== null && d !== spokenDim) {
          c.score *= 0.5;
          c.locked = false;
        }
      }
    }

    // Family-level disambiguation: spoken pack size or size hint.
    const promoteBase = (src: MatchSource): number => (src === 'alias_exact' ? 0.93 : 0.85);
    const families = new Map<string, Internal[]>();
    for (const c of found.values()) {
      const fam = (entries[c.idx] as Entry).family;
      families.set(fam, [...(families.get(fam) ?? []), c]);
    }
    for (const [fam, members] of families) {
      const siblings = byFamily.get(fam) ?? [];
      if (siblings.length < 2 || siblings.some((s) => s.packBase === null)) continue;
      const best = members.reduce((a, b) => (b.score > a.score ? b : a));
      let chosen: Entry | undefined;
      if (chunk.size_hint) {
        const stocked = siblings.filter((s) => s.item.stock > 0);
        const pool = (stocked.length > 0 ? stocked : siblings).filter((s) => s.packBase !== null);
        chosen = pool.reduce<Entry | undefined>((a, b) => {
          if (!a) return b;
          return chunk.size_hint === 'smallest' ? ((b.packBase as number) < (a.packBase as number) ? b : a) : ((b.packBase as number) > (a.packBase as number) ? b : a);
        }, undefined);
      } else if (chunk.pack_size) {
        const want = baseOf(chunk.pack_size.value, chunk.pack_size.unit);
        const wantDim = dimOf(chunk.pack_size.unit);
        chosen = siblings.find((s) => s.dim === wantDim && s.packBase !== null && Math.abs(s.packBase - want) < 1e-6);
      }
      if (!chosen) continue;
      const lifted = Math.max(best.score, promoteBase(best.source));
      for (const s of siblings) {
        if (s.idx === chosen.idx) {
          put(found, { idx: s.idx, score: 0, source: best.source, alias: best.alias, locked: true });
          const c = found.get(s.idx) as Internal;
          c.score = lifted;
          c.locked = true;
          c.source = best.source;
          c.alias = best.alias;
        } else {
          const existing = found.get(s.idx);
          if (existing) {
            existing.score = Math.min(existing.score, lifted * 0.55);
            existing.locked = false;
          } else if (chunk.size_hint) {
            found.set(s.idx, { idx: s.idx, score: lifted * 0.5, source: best.source, alias: best.alias, locked: false });
          }
        }
      }
    }

    // Out-of-stock items are slightly demoted so in-stock siblings sort first.
    for (const c of found.values()) if ((entries[c.idx] as Entry).item.stock <= 0) c.score *= 0.95;

    // Ambiguity cap: several different products tie near the top and nothing locked it in.
    const sorted = [...found.values()].sort((a, b) => b.score - a.score);
    const top = sorted[0] as Internal;
    if (top.score > AMBIGUOUS_SCORE && !top.locked) {
      const tied = sorted.filter((c) => c.score >= top.score - CAP_WINDOW && !c.locked);
      if (tied.length >= 2) {
        for (const c of tied) c.score = Math.min(c.score, AMBIGUOUS_SCORE);
      }
    }

    const result = [...found.values()]
      .filter((c) => c.score >= minScore)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const ea = entries[a.idx] as Entry;
        const eb = entries[b.idx] as Entry;
        const sa = ea.item.stock > 0 ? 1 : 0;
        const sb = eb.item.stock > 0 ? 1 : 0;
        if (sa !== sb) return sb - sa;
        return (ea.packBase ?? 0) - (eb.packBase ?? 0) || a.idx - b.idx;
      })
      .slice(0, limit);

    return result.map((c) => {
      const item = (entries[c.idx] as Entry).item;
      const cand: Candidate = {
        shop_product_id: item.shop_product_id,
        product_id: item.product_id,
        label: labelOf(item),
        score: Math.round(Math.min(1, c.score) * 1000) / 1000,
        source: c.source,
        in_stock: item.stock > 0,
      };
      if (c.alias !== undefined && c.source !== 'fuzzy') cand.alias = c.alias;
      if (c.locked) cand.locked = true;
      return cand;
    });
  }

  return { match };
}

const cache = new WeakMap<CatalogueItem[], WeakMap<Alias[], Matcher>>();

/** Match one chunk. The Fuse index is built once per (catalogue, aliases) array pair. */
export function matchSegment(chunk: ItemChunk, catalogue: CatalogueItem[], aliases: Alias[], opts?: MatchOptions): Candidate[] {
  let inner = cache.get(catalogue);
  if (!inner) {
    inner = new WeakMap();
    cache.set(catalogue, inner);
  }
  let matcher = inner.get(aliases);
  if (!matcher) {
    matcher = buildMatcher(catalogue, aliases);
    inner.set(aliases, matcher);
  }
  return matcher.match(chunk, opts);
}

/**
 * Bill-line quantity for a matched item. Loose goods: the spoken amount converted to the item's
 * unit (kg or l). Pack goods: a count of packs ("1 litre" of a 1 L pack = 1; "2 kg" of a 1 kg pack = 2).
 */
export function resolveLineQuantity(chunk: ItemChunk, item: CatalogueItem): { qty: number; unit: Unit } {
  const { value, unit } = chunk.quantity;
  if (item.is_loose) {
    let qty = value;
    if (unit === 'g' && item.unit === 'kg') qty = value / 1000;
    else if (unit === 'ml' && item.unit === 'l') qty = value / 1000;
    else if (unit === 'kg' && item.unit === 'g') qty = value * 1000;
    else if (unit === 'l' && item.unit === 'ml') qty = value * 1000;
    return { qty, unit: item.unit };
  }
  if (unit && dimOf(unit) && dimOf(unit) === dimOf(item.unit) && item.pack_size) {
    const packs = baseOf(value, unit) / baseOf(item.pack_size, item.unit);
    const rounded = Math.round(packs);
    return { qty: rounded >= 1 ? rounded : 1, unit: 'pcs' };
  }
  return { qty: value, unit: 'pcs' };
}
