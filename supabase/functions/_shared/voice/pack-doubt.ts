// Amounts that do not fit the packs an item is sold in (bugs of the 12 Dec live run):
//  - "half Maggi" billed 0.5 packet: a fraction of a packed item is never a line;
// Each becomes one fixed question with that item's pack as a chip. Loose goods
// take any amount ("ara kilo sakkarai" = 0.5 kg).
import type { Choice } from '../contracts/intents.ts';
import type { ItemChunk } from '../contracts/lang.ts';
import type { CatalogueItem, Unit } from '../contracts/types.ts';
import { labelOf } from '../lang/match.ts';

export interface PackDoubt {
  kind: 'packets';
  options: Choice[];
  /** Words for the question: {item}, {size}. */
  vars?: { item: string; size: string };
  /** Packs heard, when the number is clear and only the item is not. */
  qty?: number;
}

const MEASURES: ReadonlySet<Unit> = new Set<Unit>(['g', 'kg', 'ml', 'l']);
const choice = (c: CatalogueItem): Choice => ({ shop_product_id: c.shop_product_id, label: labelOf(c) });
/** "Maggi Masala Noodles 70 g" -> "Maggi Masala Noodles". */
const withoutPack = (name: string): string => name.replace(/\s*\d+(\.\d+)?\s*(kg|g|gm|l|ltr|ml|pcs)\s*$/i, '').trim();
/** "half Maggi" is answered with "Maggi …": the brand when that is all that was said. */
const sayName = (item: CatalogueItem, phrase: string): string =>
  item.brand && phrase.trim().toLowerCase() === item.brand.toLowerCase() ? item.brand : withoutPack(item.name) || item.name;

/** Why the amount heard cannot be a line of this item, or null when it can. */
export function packDoubt(chunk: ItemChunk, item: CatalogueItem, _catalogue: readonly CatalogueItem[]): PackDoubt | null {
  if (item.is_loose) return null;
  const { value, unit, explicit } = chunk.quantity;
  const amount = unit !== null && MEASURES.has(unit) ? { value, unit } : null;
  const item_name = sayName(item, chunk.product_phrase);
  if (!amount && explicit && !Number.isInteger(value)) {
    return { kind: 'packets', options: [choice(item)], vars: { item: item_name, size: '' } };
  }
  return null;
}
