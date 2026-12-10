// Transcript -> SegmentInfo[] : the step between the language core and the LLM / validator.
// Shared by the pipeline and the tests so both see exactly the same segments.
//   prenormalise -> segmentUtterance -> top-5 candidates per item segment (+ line quantity, rate)
//   + flags: qty_suspect (the number heard cannot be a quantity), weak (rescue path).
import type { Choice } from '../contracts/intents.ts';
import type { Alias, CatalogueItem, Language } from '../contracts/types.ts';
import { labelOf, matchSegment, resolveLineQuantity } from '../lang/match.ts';
import { parseChunk } from '../lang/normalise.ts';
import { prenormalise, type PrenormaliseResult } from '../lang/prenormalise.ts';
import { segmentUtterance } from '../lang/segment.ts';
import type { SegmentInfo } from './types.ts';
import { isSuspectQuantity, MAX_ITEM_QTY, MAX_RECEIVE_QTY, WEAK_SCORE } from './validate.ts';

/** Products every kirana sells and every demo uses; also sent to speech-to-text as keyterms. */
export const HERO_PRODUCTS = ['Parle-G', 'Surf Excel', 'Fortune', 'Maggi'] as const;

export interface ShopLang {
  catalogue: CatalogueItem[];
  aliases: Alias[];
  byId: ReadonlyMap<string, CatalogueItem>;
}

export interface BuiltSegments {
  segments: SegmentInfo[];
  prenormalised: PrenormaliseResult;
  /** Language guesses of the item chunks, in order. */
  chunkLanguages: Language[];
  /** Chips used to pad a clarification to two options: loose matches of the unmatched phrases, then common items. */
  fallbackOptions: Choice[];
}

const MAX_FALLBACK = 5;

/** In-stock hero products first, then anything in stock. */
export function commonItems(catalogue: readonly CatalogueItem[], limit = MAX_FALLBACK): Choice[] {
  const out: Choice[] = [];
  const add = (item: CatalogueItem | undefined): void => {
    if (!item || out.length >= limit || out.some((o) => o.shop_product_id === item.shop_product_id)) return;
    out.push({ shop_product_id: item.shop_product_id, label: labelOf(item) });
  };
  const inStock = catalogue.filter((c) => c.stock > 0);
  for (const hero of HERO_PRODUCTS) add(inStock.find((c) => c.name.toLowerCase().startsWith(hero.toLowerCase())));
  for (const c of inStock) add(c);
  for (const c of catalogue) add(c);
  return out;
}

/** id -> label for every product, for the LLM rescue prompt and the validator's pool. */
export function catalogueDigest(catalogue: readonly CatalogueItem[]): Map<string, string> {
  return new Map(catalogue.map((c) => [c.shop_product_id, labelOf(c)]));
}

export interface BuildOptions {
  /** 'customer' turns off the round 4 owner phrases (set_price, add_product, navigate, ...). Default owner. */
  mode?: 'owner' | 'customer';
  /** 'YYYY-MM-DD' for spoken expiry dates. */
  today?: string;
  /** Scan-fix: the camera sheet is open (stock intake only; see scan.ts). */
  scan?: boolean;
}

export function buildSegments(transcript: string, shop: ShopLang, opts: BuildOptions = {}): BuiltSegments {
  const score = (phrase: string): number => matchSegment(parseChunk(phrase), shop.catalogue, shop.aliases, { limit: 1 })[0]?.score ?? 0;
  const prenormalised = prenormalise(transcript, { score });
  const raw = segmentUtterance(prenormalised.text, { owner: opts.mode !== 'customer', today: opts.today, scan: opts.scan === true && opts.mode !== 'customer' });
  const loose: Choice[] = [];
  const chunkLanguages: Language[] = [];

  const segments = raw.map((s, index): SegmentInfo => {
    if (s.type === 'command') return { type: 'command', index, raw: s.raw, command: s.command };
    if (s.chunk.language) chunkLanguages.push(s.chunk.language);
    // "idha" / "this": nothing to match by words; the camera (or a clarification) names the product.
    const candidates = (s.deictic ? [] : matchSegment(s.chunk, shop.catalogue, shop.aliases, { limit: 5 })).flatMap((c) => {
      const item = shop.byId.get(c.shop_product_id);
      if (!item) return [];
      const { qty, unit } = resolveLineQuantity(s.chunk, item);
      return [{ ...c, qty, unit, price_paise: item.price_paise }];
    });
    // A new product spoken with a pack size ("Good Day 200 g") is not the stocked 100 g pack: never locked onto it.
    const np = s.new_product;
    if (np && np.pack_size !== null && np.unit) {
      const base = (v: number, u: string): number => (u === 'kg' || u === 'l' ? v * 1000 : v);
      for (const c of candidates) {
        const item = shop.byId.get(c.shop_product_id);
        if (item && (item.pack_size === null || base(item.pack_size, item.unit) !== base(np.pack_size, np.unit))) delete c.locked;
      }
    }
    // A stock question has no quantity to doubt; a receipt may be larger than any sale.
    const qty_suspect = s.role !== 'stock_query' && s.role !== 'set_price' && s.role !== 'add_product' && isSuspectQuantity(s.chunk.quantity, s.role === 'receive_stock' ? MAX_RECEIVE_QTY : MAX_ITEM_QTY);
    const weak = !qty_suspect && s.chunk.product_phrase.length > 0 && (candidates[0]?.score ?? 0) < WEAK_SCORE;
    if (candidates.length === 0 && s.chunk.product_phrase && s.role !== 'add_product') {
      // Nothing above the normal floor: keep whatever faint matches exist as chips of last resort.
      for (const c of matchSegment(s.chunk, shop.catalogue, shop.aliases, { limit: 3, minScore: 0.05 })) {
        if (!loose.some((o) => o.shop_product_id === c.shop_product_id)) loose.push({ shop_product_id: c.shop_product_id, label: c.label });
      }
    }
    return {
      type: 'item',
      index,
      raw: s.raw,
      quantity: s.chunk.quantity,
      size_hint: s.chunk.size_hint,
      candidates,
      product_phrase: s.chunk.product_phrase,
      ...(qty_suspect ? { qty_suspect } : {}),
      ...(weak ? { weak } : {}),
      ...(s.role ? { role: s.role } : {}),
      ...(s.price_paise !== undefined ? { price_paise: s.price_paise } : {}),
      ...(s.expiry ? { expiry: s.expiry } : {}),
      ...(s.new_product ? { new_product: s.new_product } : {}),
      ...(s.deictic ? { deictic: true } : {}),
    };
  });

  const fallbackOptions = [...loose];
  for (const c of commonItems(shop.catalogue)) {
    if (fallbackOptions.length >= MAX_FALLBACK) break;
    if (!fallbackOptions.some((o) => o.shop_product_id === c.shop_product_id)) fallbackOptions.push(c);
  }
  return { segments, prenormalised, chunkLanguages, fallbackOptions };
}
