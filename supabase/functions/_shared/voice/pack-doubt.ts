// Amounts that do not fit the packs an item is sold in (bugs of the 12 Dec live run):
//  - "half Maggi" billed 0.5 packet: a fraction of a packed item is never a line;
//  - "250 ml oil" billed a 1 L bottle: an amount that is not a whole number of the pack is never rounded;
//  - "oil" billed Fortune Sunflower 1 L: oil with no brand or kind names no item.
// Each becomes one fixed question with that item's packs (or the shop's oils) as chips. Loose goods
// take any amount ("ara kilo sakkarai" = 0.5 kg).
import type { Choice } from '../contracts/intents.ts';
import type { ItemChunk } from '../contracts/lang.ts';
import type { CatalogueItem, Unit } from '../contracts/types.ts';
import { familyKey, labelOf, packMatches, resolveLineQuantity } from '../lang/match.ts';

export interface PackDoubt {
  kind: 'packets' | 'which_pack' | 'which_oil';
  options: Choice[];
  /** Words for the question: {item}, {size}. */
  vars?: { item: string; size: string };
  /** Packs heard, when the number is clear and only the item is not ("rendu oil"). */
  qty?: number;
}

const MEASURES: ReadonlySet<Unit> = new Set<Unit>(['g', 'kg', 'ml', 'l']);
const MAX_CHOICES = 5;
/** "100 g" of a 95 g soap is one; 200 g of 70 g packs is not three. */
const WHOLE_PACKS_TOLERANCE = 0.06;

const base = (v: number, u: Unit): number => (u === 'kg' || u === 'l' ? v * 1000 : v);
const dim = (u: Unit): 'mass' | 'volume' | 'count' => (u === 'g' || u === 'kg' ? 'mass' : u === 'ml' || u === 'l' ? 'volume' : 'count');
const choice = (c: CatalogueItem): Choice => ({ shop_product_id: c.shop_product_id, label: labelOf(c) });
/** "Maggi Masala Noodles 70 g" -> "Maggi Masala Noodles". */
const withoutPack = (name: string): string => name.replace(/\s*\d+(\.\d+)?\s*(kg|g|gm|l|ltr|ml|pcs)\s*$/i, '').trim();
/** "half Maggi" is answered with "Maggi …": the brand when that is all that was said. */
const sayName = (item: CatalogueItem, phrase: string): string =>
  item.brand && phrase.trim().toLowerCase() === item.brand.toLowerCase() ? item.brand : withoutPack(item.name) || item.name;

/** Whole packs in a spoken amount, or null when it is not close to a whole number of this pack. */
function wholePacks(item: CatalogueItem, value: number, unit: Unit): number | null {
  if (item.pack_size === null || dim(unit) !== dim(item.unit)) return null;
  const packs = base(value, unit) / base(item.pack_size, item.unit);
  const n = Math.round(packs);
  return n >= 1 && Math.abs(packs - n) < WHOLE_PACKS_TOLERANCE ? n : null;
}

/** Why the amount heard cannot be a line of this item, or null when it can. */
export function packDoubt(chunk: ItemChunk, item: CatalogueItem, catalogue: readonly CatalogueItem[]): PackDoubt | null {
  if (item.is_loose) return null;
  const { value, unit, explicit } = chunk.quantity;
  const amount = unit !== null && MEASURES.has(unit) ? { value, unit } : null;
  const size = amount ?? chunk.pack_size;
  const item_name = sayName(item, chunk.product_phrase);
  if (!amount && explicit && !Number.isInteger(value)) {
    return { kind: 'packets', options: [choice(item)], vars: { item: item_name, size: '' } };
  }
  const fits = amount ? wholePacks(item, value, amount.unit) !== null : !size || packMatches(item, size);
  if (fits || !size) return null;
  const packs = catalogue
    // "Maggi Masala Noodles 4 Pack 280 g" is a pack of "Maggi Masala Noodles" too.
    .filter((c) => !c.is_loose && (familyKey(c) === familyKey(item) || (c.brand === item.brand && withoutPack(c.name).startsWith(`${withoutPack(item.name)} `))))
    .sort((a, b) => base(a.pack_size ?? 0, a.unit) - base(b.pack_size ?? 0, b.unit));
  return {
    kind: 'which_pack',
    options: (packs.length ? packs : [item]).slice(0, MAX_CHOICES).map(choice),
    vars: { item: item_name, size: `${size.value} ${size.unit === 'l' ? 'L' : size.unit}` },
    ...(!amount && explicit && Number.isInteger(value) ? { qty: value } : {}),
  };
}

const OIL_WORDS = new Set(['oil', 'oils', 'ennai', 'ennei', 'enney', 'yennai', 'tel', 'thel', 'aayil', 'oyal', 'oyil']);
const OIL_EXTRA = new Set(['cooking', 'refined', 'samayal', 'khana', 'khane', 'wala', 'ka', 'ke', 'ek', 'oru', 'edible', 'plain']);

/** "oil", "ennai", "cooking oil": no brand and no kind said. */
export function isPlainOil(phrase: string): boolean {
  const w = phrase.toLowerCase().split(/\s+/).filter(Boolean);
  return w.some((x) => OIL_WORDS.has(x)) && w.every((x) => OIL_WORDS.has(x) || OIL_EXTRA.has(x));
}

/** The oils to choose from for plain "oil" (`usual`, the one the shop's alias names, first); null when the shop has only one (or none). */
export function oilChoices(chunk: ItemChunk, catalogue: readonly CatalogueItem[], usual?: string): { items: CatalogueItem[]; doubt: PackDoubt } | null {
  if (!isPlainOil(chunk.product_phrase)) return null;
  const oils = catalogue.filter((c) => c.category === 'oil' && !c.is_loose && /\boil\b/i.test(c.name));
  if (oils.length < 2) return null;
  const q = chunk.quantity;
  const fitting = oils.filter((c) => packDoubt(chunk, c, catalogue) === null);
  // One number has to be right for every chip ("2 litre oil" = two 1 L bottles; a 5 L can is not offered).
  const counts = fitting.map((c) => resolveLineQuantity(chunk, c).qty);
  const qty = counts.length && q.explicit ? Math.min(...counts) : undefined;
  const pool = (fitting.length ? fitting.filter((_, i) => qty === undefined || counts[i] === qty) : oils).slice();
  // In stock first, one pack of each oil before a second pack of the same one; cheapest pack first.
  pool.sort((a, b) => Number(b.shop_product_id === usual) - Number(a.shop_product_id === usual) || Number(b.stock > 0) - Number(a.stock > 0) || a.price_paise - b.price_paise);
  const seen = new Set<string>();
  const first: CatalogueItem[] = [];
  const more: CatalogueItem[] = [];
  for (const c of pool) {
    (seen.has(familyKey(c)) ? more : first).push(c);
    seen.add(familyKey(c));
  }
  const items = [...first, ...more].slice(0, MAX_CHOICES);
  return { items, doubt: { kind: 'which_oil', options: items.map(choice), ...(qty !== undefined && fitting.length ? { qty } : {}) } };
}
