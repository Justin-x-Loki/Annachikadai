// add_product alternatives, ranked by NAME (new-item reply fix, case 2).
//
// Live: the shop had an owner-made item "britannia 50 50" (100 g); the new-item card for
// "Britannia 50-50" offered Britannia Good Day (the global alias "britannia" -> Good Day) and not the
// same-named item, so confirming would have created a duplicate. Now:
//  - names are compared after normalising case, punctuation, number words and pack sizes
//    ("Britannia 50-50", "britannia 50 50", "Britannia fifty fifty", "britannia 50 50 100 g" are the
//    same name);
//  - an item whose name equals / contains the proposed name ranks first (`sameName`), then items that
//    share a real (non-brand) name word, then the matcher's other look-alikes (a bare brand / alias
//    hit last);
//  - the echo (echo-text.ts) says "Already in your shop: <label>…" only for a same-name first
//    alternative, and never "Is this <alias hit>?".
import type { Choice } from '../contracts/intents.ts';
import { phoneticKey } from '../lang/match.ts';
import { MEASURE_UNITS, readNumberAt } from '../lang/owner-phrases.ts';

const SIZE_UNITS = new Set([...Object.keys(MEASURE_UNITS), 'pcs', 'pc', 'gms', 'gm']);

/** Normalised name words: lower case, no punctuation, number words as digits ("fifty fifty" -> 50 50),
 *  pack sizes dropped ("100 g", "100g", "1.5 kg"), each word keyed by sound (spelling variants). */
export function nameKeys(name: string): string[] {
  const cl = name
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .split(/[^\p{L}\p{M}\p{N}.]+/u)
    .map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < cl.length; ) {
    const n = readNumberAt(cl, i);
    if (n) {
      if (SIZE_UNITS.has(cl[i + n.len] ?? '')) {
        i += n.len + 1;
        continue;
      }
      out.push(String(n.value));
      i += n.len;
      continue;
    }
    const k = phoneticKey(cl[i] as string);
    if (k) out.push(k);
    i++;
  }
  return out;
}

function containsRun(hay: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((w, k) => hay[i + k] === w)) return true;
  return false;
}

/**
 * True when the shop item's name is the proposed name: equal after normalising, or containing it as a
 * run of words ("Maggi" in "Maggi Noodles 70 g"). A proposed name that is only the item's brand
 * ("Britannia" vs "Britannia Good Day") is not a same-name item.
 */
export function sameName(proposed: string, itemName: string, itemBrand?: string | null): boolean {
  const p = nameKeys(proposed);
  const it = nameKeys(itemName);
  if (p.length === 0 || it.length === 0) return false;
  if (p.join('') === it.join('')) return true;
  if (itemBrand && p.join(' ') === nameKeys(itemBrand).join(' ')) return false;
  return containsRun(it, p);
}

export interface AltCandidate {
  shop_product_id: string;
  label: string;
  /** The item's own name (for sameName); the label when unknown. */
  name: string;
  brand: string | null;
  /** The matcher's score (0 for an item found only by the name scan). */
  score: number;
}

/** Share of name words in common, brand words not counted (Dice on the sets). */
function nameOverlap(p: readonly string[], it: readonly string[], brandKeys: ReadonlySet<string>): number {
  const a = new Set(p.filter((w) => !brandKeys.has(w)));
  const b = new Set(it.filter((w) => !brandKeys.has(w)));
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return (2 * common) / (a.size + b.size);
}

/** Overlap at least this good brings in a shop item the matcher did not offer. */
const SCAN_OVERLAP = 0.5;

/**
 * Up to `max` alternatives for a proposed new name: same-name items first, then items sharing real
 * name words (by overlap), then the matcher's other look-alikes (by matcher score). `matched`: the
 * matcher's candidates (already filtered by the caller's threshold); `scan`: other shop items, kept
 * only when same-name or a strong name overlap.
 */
export function rankAlternatives(proposed: string, matched: readonly AltCandidate[], scan: readonly AltCandidate[], max = 3): Choice[] {
  const p = nameKeys(proposed);
  if (p.length === 0) return [];
  type Row = { c: AltCandidate; tier: number; sim: number; order: number };
  const rows = new Map<string, Row>();
  const add = (c: AltCandidate, fromMatcher: boolean, order: number): void => {
    if (rows.has(c.shop_product_id)) return;
    const it = nameKeys(c.name);
    const brandKeys = new Set(c.brand ? nameKeys(c.brand) : []);
    const same = sameName(proposed, c.name, c.brand);
    const sim = nameOverlap(p, it, brandKeys);
    if (!fromMatcher && !same && sim < SCAN_OVERLAP) return;
    rows.set(c.shop_product_id, { c, tier: same ? 0 : sim > 0 ? 1 : 2, sim, order });
  };
  matched.forEach((c, k) => add(c, true, k));
  scan.forEach((c, k) => add(c, false, matched.length + k));
  return [...rows.values()]
    .sort((a, b) => a.tier - b.tier || b.sim - a.sim || b.c.score - a.c.score || a.order - b.order)
    .slice(0, max)
    .map((r) => ({ shop_product_id: r.c.shop_product_id, label: r.c.label }));
}
