// Which line(s) of the open bills a "take it off" item names ("Maggi venaam", "Surf 500 g cancel").
// Only lines that are really on a bill are ever returned: an item that is not on the bill gets one
// line saying so, never a change (validate.ts).
import type { ItemChunk } from '../contracts/lang.ts';
import type { CatalogueItem } from '../contracts/types.ts';
import { familyKey, packMatches, phoneticKey } from '../lang/match.ts';
import { tokenize } from '../lang/normalise.ts';
import type { CandidateLine } from './types.ts';

export interface LineMatches {
  /** Lines the words name: the matched item, another pack of it, or a name holding every word said. */
  sure: string[];
  /** Lines that share only some of the words; offered as chips when the item itself is not known. */
  maybe: string[];
}

const SURE_SCORE = 0.6;
const KNOWN_SCORE = 0.75;
const TIE = 0.05;

export function matchBillLines(chunk: ItemChunk, candidates: readonly CandidateLine[], lines: readonly CatalogueItem[], byId: ReadonlyMap<string, CatalogueItem>): LineMatches {
  const sure: string[] = [];
  const maybe: string[] = [];
  const said = chunk.product_phrase.split(' ').filter((w) => w.length > 0).map(phoneticKey);
  const best = candidates[0];
  const top = candidates.filter((c) => best && c.score >= SURE_SCORE && c.score >= best.score - TIE);
  const families = new Set(top.flatMap((c) => {
    const item = byId.get(c.shop_product_id);
    return item ? [familyKey(item)] : [];
  }));
  /** "Maggi Masala Noodles" also names "Maggi Masala Noodles 4 Pack" (whole words only). */
  const related = (key: string): boolean => [...families].some((f) => f === key || `${key} `.startsWith(`${f} `));
  const known = best !== undefined && best.score >= KNOWN_SCORE;
  for (const item of lines) {
    const id = item.shop_product_id;
    const name = new Set(tokenize(`${item.brand ?? ''} ${item.name}`).map(phoneticKey));
    const shared = said.filter((w) => name.has(w)).length;
    const named = top.some((c) => c.shop_product_id === id) || related(familyKey(item)) || (said.length > 0 && shared === said.length);
    if (named) {
      // "Surf 500 g venaam" with only the 1 kg pack on the bill: that line is not the one meant.
      if (chunk.pack_size && !item.is_loose && !packMatches(item, chunk.pack_size)) continue;
      sure.push(id);
    } else if (shared > 0 && !known) maybe.push(id);
  }
  return { sure, maybe };
}
