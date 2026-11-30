// Test helper: the same segment -> candidates step the pipeline performs, over the lang fixtures.
import { makeAliases, makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { matchSegment, resolveLineQuantity } from '../../lang/match.ts';
import { segmentUtterance } from '../../lang/segment.ts';
import type { SegmentInfo } from '../types.ts';

export const catalogue = makeCatalogue();
export const aliases = makeAliases();
export const byId = new Map(catalogue.map((c) => [c.shop_product_id, c]));

export function segmentsFor(text: string): SegmentInfo[] {
  return segmentUtterance(text).map((s, index): SegmentInfo => {
    if (s.type === 'command') return { type: 'command', index, raw: s.raw, command: s.command };
    const candidates = matchSegment(s.chunk, catalogue, aliases, { limit: 5 }).flatMap((c) => {
      const item = byId.get(c.shop_product_id);
      if (!item) return [];
      const { qty, unit } = resolveLineQuantity(s.chunk, item);
      return [{ ...c, qty, unit, price_paise: item.price_paise }];
    });
    return { type: 'item', index, raw: s.raw, quantity: s.chunk.quantity, size_hint: s.chunk.size_hint, candidates };
  });
}
