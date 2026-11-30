// How a voice item becomes a line quantity (shared by the owner bill and the customer cart).
// Loose goods are sold in their kg/l; pack goods are counted in packs (unit 'pcs').
import type { IntentItem } from '@shared/contracts/intents.ts';
import type { CatalogueItem, Unit } from '@shared/contracts/types.ts';

/** Converts an amount between g/kg and ml/l; other pairs are returned unchanged. */
export function convertQty(qty: number, from: Unit, to: Unit): number {
  if (from === to) return qty;
  if (from === 'g' && to === 'kg') return qty / 1000;
  if (from === 'ml' && to === 'l') return qty / 1000;
  if (from === 'kg' && to === 'g') return qty * 1000;
  if (from === 'l' && to === 'ml') return qty * 1000;
  return qty;
}

export function lineUnit(item: CatalogueItem): Unit {
  return item.is_loose ? item.unit : 'pcs';
}

/** Pack goods: a count, or a spoken amount ("2 kilo" of a 1 kg pack) turned into packs (≥ 1).
 *  Loose goods: the spoken amount in the item's unit ("arai kilo" → 0.5). */
export function lineQty(it: Pick<IntentItem, 'qty' | 'unit'>, item: CatalogueItem): number {
  if (item.is_loose) return convertQty(it.qty, it.unit, item.unit);
  if (it.unit === 'pcs' || !item.pack_size) return it.qty;
  return Math.max(1, Math.round(convertQty(it.qty, it.unit, item.unit) / item.pack_size));
}
