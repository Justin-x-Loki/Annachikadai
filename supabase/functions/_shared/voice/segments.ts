// Transcript -> SegmentInfo[] : the step between the language core and the LLM / validator.
// Shared by the pipeline and the tests so both see exactly the same segments.
//   prenormalise -> segmentUtterance -> top-5 candidates per item segment (+ line quantity, rate)
//   + flags: qty_suspect (the number heard cannot be a quantity), weak (rescue path).
import type { Choice } from '../contracts/intents.ts';
import type { Alias, CatalogueItem, Language } from '../contracts/types.ts';
import { familyKey, labelOf, matchSegment, packMatches, resolveLineQuantity } from '../lang/match.ts';
import { parseChunk } from '../lang/normalise.ts';
import { prenormalise, type PrenormaliseResult } from '../lang/prenormalise.ts';
import { segmentUtterance } from '../lang/segment.ts';
import { findNumberNamed, hasDoubledNumber } from './number-names.ts';
import { oilChoices, packDoubt } from './pack-doubt.ts';
import { matchBillLines } from './remove-lines.ts';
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
/** The score the matcher gives packs of one item that tie ("Surf" = 500 g and 1 kg). */
const PACK_TIE_SCORE = 0.7;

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
  /** Items on the open bills (context.bill_lines): what "Maggi venaam" can take off. */
  billItemIds?: readonly string[];
}

export function buildSegments(transcript: string, shop: ShopLang, opts: BuildOptions = {}): BuiltSegments {
  const score = (phrase: string): number => matchSegment(parseChunk(phrase), shop.catalogue, shop.aliases, { limit: 1 })[0]?.score ?? 0;
  const prenormalised = prenormalise(transcript, { score });
  const raw = segmentUtterance(prenormalised.text, { owner: opts.mode !== 'customer', today: opts.today, scan: opts.scan === true && opts.mode !== 'customer' });
  const loose: Choice[] = [];
  const chunkLanguages: Language[] = [];

  const onBills = [...new Set(opts.billItemIds ?? [])].flatMap((id) => shop.byId.get(id) ?? []);
  const segments = raw.map((s, index): SegmentInfo => {
    if (s.type === 'command') return { type: 'command', index, raw: s.raw, command: s.command };
    if (s.chunk.language) chunkLanguages.push(s.chunk.language);
    // Reliability fix 1: "Britannia fifty fifty rendu" names "Britannia 50-50" (x2), never 50 of
    // whatever the brand alias names. A doubled number no item name holds is never a quantity.
    const nn = !s.deictic && s.role !== 'add_product' ? findNumberNamed(s.chunk, shop.catalogue, shop.aliases) : null;
    let chunk = nn ? nn.chunk : s.chunk;
    // Reliability fix 4: "Amul butter … new stock tin": "tin" is how speech-to-text writes both
    // "teen" (3) and a misheard "ten". In a receipt it is never trusted as the quantity: asked.
    const tinOnly = s.role === 'receive_stock' && chunk.quantity.explicit && chunk.quantity.value === 3 && /\btin\b/i.test(s.raw) && !/\b(3|three|teen|moonu|munu|mooru)\b/i.test(s.raw);
    if (tinOnly) chunk = { ...chunk, quantity: { ...chunk.quantity, explicit: false } };
    const doubled = !nn && !s.deictic && s.role !== 'add_product' && s.role !== 'stock_query' && s.role !== 'set_price' && hasDoubledNumber(s.chunk.raw);
    // "idha" / "this": nothing to match by words; the camera (or a clarification) names the product.
    const candidates = (s.deictic ? [] : matchSegment(chunk, shop.catalogue, shop.aliases, { limit: 5 })).flatMap((c) => {
      const item = shop.byId.get(c.shop_product_id);
      if (!item) return [];
      const { qty, unit } = resolveLineQuantity(chunk, item);
      const doubt = s.role ? null : packDoubt(chunk, item, shop.catalogue);
      return [{ ...c, qty, unit, price_paise: item.price_paise, ...(doubt ? { pack_doubt: doubt } : {}) }];
    });
    // Plain "oil" names no item: the shop's oils are offered, none is certain.
    const oil = s.deictic || s.role === 'remove' || s.role === 'add_product' ? null : oilChoices(chunk, shop.catalogue, candidates[0]?.shop_product_id);
    if (oil) {
      candidates.splice(0, candidates.length, ...oil.items.map((item) => ({
        shop_product_id: item.shop_product_id, product_id: item.product_id, score: 0.7, label: labelOf(item), source: 'alias_exact' as const, in_stock: item.stock > 0, ...resolveLineQuantity(chunk, item), price_paise: item.price_paise,
      })));
    }
    if (nn) {
      // The named item first; other words said ("maska chaska") or two leftover numbers: not certain.
      const at = candidates.findIndex((c) => c.shop_product_id === nn.item.shop_product_id);
      if (at > 0) candidates.unshift(...candidates.splice(at, 1));
      if (nn.extra.length || nn.doubt) {
        for (const c of candidates) {
          delete c.locked;
          c.score = Math.min(c.score, 0.7);
        }
      }
    }
    if (doubled && !opts.scan) {
      // Counter / non-scan receipts: never locked, never shown to the text model as a quantity
      // (scan mode has its own doubt handling, scan.ts).
      for (const c of candidates) {
        delete c.locked;
        c.score = Math.min(c.score, 0.7);
      }
    }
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
    const qty_suspect =
      ((doubled || nn?.doubt === true) && !opts.scan) ||
      (s.role !== 'stock_query' && s.role !== 'remove' && s.role !== 'set_price' && s.role !== 'add_product' && isSuspectQuantity(chunk.quantity, s.role === 'receive_stock' ? MAX_RECEIVE_QTY : MAX_ITEM_QTY));
    const weak = !qty_suspect && chunk.product_phrase.length > 0 && (candidates[0]?.score ?? 0) < WEAK_SCORE;
    if (candidates.length === 0 && chunk.product_phrase && s.role !== 'add_product' && s.role !== 'remove') {
      // Nothing above the normal floor: keep whatever faint matches exist as chips of last resort.
      for (const c of matchSegment(chunk, shop.catalogue, shop.aliases, { limit: 3, minScore: 0.05 })) {
        if (!loose.some((o) => o.shop_product_id === c.shop_product_id)) loose.push({ shop_product_id: c.shop_product_id, label: c.label });
      }
    }
    const bestItem = candidates[0] ? shop.byId.get(candidates[0].shop_product_id) : undefined;
    const other_pack = s.role === 'set_price' && chunk.pack_size !== null && bestItem !== undefined && !bestItem.is_loose && !packMatches(bestItem, chunk.pack_size);
    /** "sugar rate half kilo 25": a loose rate is per kilo / litre, so this number needs a look. */
    const part_rate = s.role === 'set_price' && bestItem?.is_loose === true && chunk.pack_size !== null && resolveLineQuantity(chunk, bestItem).qty !== 1;
    // Every close match is a pack of one item: the item is certain, whatever the amount.
    const top = candidates[0];
    const close = top ? candidates.filter((c) => c.score >= top.score - 0.05).map((c) => shop.byId.get(c.shop_product_id)) : [];
    const onePack = close.length > 1 && top !== undefined && top.score >= PACK_TIE_SCORE && close.every((c) => c && bestItem && familyKey(c) === familyKey(bestItem));
    const certain = !!top && (top.locked === true || onePack);
    const amountDoubt = certain && top.pack_doubt?.kind === 'packets' && onePack ? { ...top.pack_doubt, options: candidates.slice(0, close.length).map((c) => ({ shop_product_id: c.shop_product_id, label: c.label })) } : top?.pack_doubt;
    const pack_doubt = s.role || s.deictic || qty_suspect || opts.scan ? undefined : (oil?.doubt ?? (certain ? amountDoubt : undefined));
    // A receipt of "half Maggi" has no number of packets either.
    const part_receipt = s.role === 'receive_stock' && chunk.quantity.explicit && bestItem?.is_loose === false && !Number.isInteger(chunk.quantity.value) && resolveLineQuantity(chunk, bestItem).qty === chunk.quantity.value;
    return {
      type: 'item',
      index,
      raw: s.raw,
      quantity: chunk.quantity,
      size_hint: chunk.size_hint,
      candidates,
      product_phrase: chunk.product_phrase,
      ...(qty_suspect ? { qty_suspect } : {}),
      ...((doubled && !opts.scan) || nn?.doubt || tinOnly || part_receipt ? { qty_doubt: true as const } : {}),
      ...(nn ? { number_named: true as const } : {}),
      ...(weak ? { weak } : {}),
      ...(s.role ? { role: s.role } : {}),
      ...(pack_doubt ? { pack_doubt } : {}),
      ...(other_pack ? { other_pack: true as const } : {}),
      ...(part_rate ? { part_rate: true as const } : {}),
      ...(s.price_paise !== undefined ? { price_paise: s.price_paise } : {}),
      ...(s.expiry ? { expiry: s.expiry } : {}),
      ...(s.new_product ? { new_product: s.new_product } : {}),
      ...(s.deictic ? { deictic: true } : {}),
      ...(s.role === 'remove' ? { on_bill: matchBillLines(chunk, candidates, onBills, shop.byId), ...(s.bill_no ? { remove_bill: s.bill_no } : {}) } : {}),
    };
  });

  const fallbackOptions = [...loose];
  for (const c of commonItems(shop.catalogue)) {
    if (fallbackOptions.length >= MAX_FALLBACK) break;
    if (!fallbackOptions.some((o) => o.shop_product_id === c.shop_product_id)) fallbackOptions.push(c);
  }
  return { segments, prenormalised, chunkLanguages, fallbackOptions };
}
