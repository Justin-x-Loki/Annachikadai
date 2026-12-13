// Test helper: the same segment -> candidates step the pipeline performs, over the lang fixtures.
import { makeAliases, makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { buildSegments, type BuiltSegments } from '../segments.ts';
import type { SegmentInfo } from '../types.ts';

export const catalogue = makeCatalogue();
export const aliases = makeAliases();
export const byId = new Map(catalogue.map((c) => [c.shop_product_id, c]));

export function build(text: string): BuiltSegments {
  return buildSegments(text, { catalogue, aliases, byId });
}

export function segmentsFor(text: string): SegmentInfo[] {
  return build(text).segments;
}
