// Scan-fix: speech while the "Scan item" camera sheet is open (request context.mode 'scan').
//
// The owner opened the camera to RECEIVE stock, so nothing said there may touch a bill. The first
// webcam test showed why this needs its own mode: "Parle-G fifty fifty and surpa." had no arrival
// word ("maal aaya", "vandhu iruku") and no "idha", so it was an ordinary bill sentence and the LLM
// put 50 Parle-G and a Surf on the open bill.
//
// In scan mode (all deterministic, the text LLM is never called):
//  - every item piece is a stock receipt (segment.ts `scan`), so a named product is receive_stock;
//  - bill commands (switch / close / cancel / paid / pickup / order ready / briefing / navigate) are
//    dropped; when nothing else was said the owner gets one short "scanning stock" line;
//  - one item named twice ("Parle-G, Parle-G") is one item; a bare number ("…, ten") is that item's
//    quantity; "ninety rupees" is that item's rate (set_price, or the price of a new item);
//  - a doubled number ("fifty fifty") or two different numbers for the same item is never written:
//    the owner is asked (a "50-50" biscuit in the catalogue is offered as a chip too);
//  - nothing spoken about quantity asks "How many came in?" (it is never assumed to be 1), also for
//    an item a barcode or a photo locked;
//  - no product named + a barcode / photo: that names the item ("fifty" alone works, no "idha" needed);
//  - a product named + a barcode of another item of this shop: ask which.
// validate.ts finishes the job (pool.scan) and `scanIntents` drops anything bill-shaped that is left.
import type { Choice, Intent, IntentType } from '../contracts/intents.ts';
import type { CatalogueItem } from '../contracts/types.ts';
import { labelOf } from '../lang/match.ts';
import { isDeicticWord, readNumberAt } from '../lang/owner-phrases.ts';
import type { ShopLang } from './segments.ts';
import type { CandidateLine, ItemSegmentInfo, SegmentInfo } from './types.ts';

/** Intents the client may apply while the scan sheet is open. Everything else is dropped. */
export const SCAN_ALLOWED: ReadonlySet<IntentType> = new Set<IntentType>([
  'receive_stock',
  'set_price',
  'add_product',
  'ask_clarification',
  'query_stock',
  'query_expiring',
]);

const isItem = (s: SegmentInfo): s is ItemSegmentInfo => s.type === 'item';
const isReceipt = (s: SegmentInfo): s is ItemSegmentInfo => isItem(s) && s.role === 'receive_stock';
const words = (raw: string): string[] => raw.toLowerCase().split(/[\s\-–—/]+/).map((w) => w.replace(/[^a-z0-9ऀ-෿]/g, '')).filter(Boolean);
/** Named by real product words (not only "idha" / a number). */
const named = (s: ItemSegmentInfo): boolean => !s.deictic && (s.product_phrase ?? '').trim().length > 0;
/** Only a number was said ("ten"), no "idha" / "this". */
const bareQty = (s: ItemSegmentInfo): boolean =>
  !named(s) && s.quantity.explicit && !words(s.raw).some(isDeicticWord) && !s.new_product;

/** The same number said twice in a row ("fifty fifty", "50 50", "50-50", "twenty five twenty five");
 *  null when not. Compound numbers count as one ("twenty five" = 25, never a doubt). */
export function repeatedNumber(raw: string): number | null {
  const w = words(raw);
  let prev: { value: number; end: number } | null = null;
  for (let i = 0; i < w.length; ) {
    const n = readNumberAt(w, i);
    if (!n) {
      prev = null;
      i++;
      continue;
    }
    if (prev && prev.end === i && prev.value === n.value) return n.value;
    prev = { value: n.value, end: i + n.len };
    i += n.len;
  }
  return null;
}

/** Catalogue items whose name holds "N-N" / "N N" ("Britannia 50-50"): the doubled number may be a name. */
function doubledNameItems(n: number, shop: ShopLang): Choice[] {
  const re = new RegExp(`(^|[^0-9])${n}\\s*[-–]?\\s*${n}([^0-9]|$)`);
  return shop.catalogue.filter((c) => re.test(c.name)).slice(0, 3).map((c) => ({ shop_product_id: c.shop_product_id, label: labelOf(c) }));
}

const topId = (s: ItemSegmentInfo): string | null => s.candidates[0]?.shop_product_id ?? null;
const samePhrase = (a: ItemSegmentInfo, b: ItemSegmentInfo): boolean =>
  (a.product_phrase ?? '').trim().toLowerCase() === (b.product_phrase ?? '').trim().toLowerCase() && topId(a) === topId(b);

function setDoubt(s: ItemSegmentInfo): void {
  s.qty_doubt = true;
  s.quantity = { ...s.quantity, explicit: false };
}

/** Gives `into` the quantity of `from` (a repeat or a bare number); two different numbers = doubt. */
function mergeQty(into: ItemSegmentInfo, from: ItemSegmentInfo): void {
  if (from.qty_doubt) setDoubt(into);
  if (!from.quantity.explicit || from.qty_suspect) {
    if (from.qty_suspect && !into.quantity.explicit) into.qty_suspect = true;
    return;
  }
  if (!into.quantity.explicit && !into.qty_doubt) {
    into.quantity = from.quantity;
    for (const c of into.candidates) c.qty = from.quantity.value;
    if (from.qty_suspect) into.qty_suspect = true;
    return;
  }
  if (into.quantity.explicit && into.quantity.value !== from.quantity.value) setDoubt(into);
}

export interface ScanPrep {
  segments: SegmentInfo[];
  /** Commands that were dropped (for diagnostics / the "scanning stock" line). */
  dropped: string[];
  /** Receipts named by product words, after merging repeats. */
  namedReceipts: ItemSegmentInfo[];
}

/**
 * Rewrites the segments of a scan-mode utterance (see the file header). `hasCamera`: the request
 * carries a photo or a valid barcode, so an utterance that names no product (only a rate or an
 * expiry) still gets a receipt for the camera to name.
 */
export function prepareScan(input: readonly SegmentInfo[], shop: ShopLang, opts: { hasCamera: boolean }): ScanPrep {
  const dropped: string[] = [];
  let segs: SegmentInfo[] = [];
  for (const s of input) {
    if (s.type === 'command') {
      if (s.command.kind === 'query_expiring') segs.push(s);
      else dropped.push(s.command.kind);
      continue;
    }
    // An item with no role cannot happen with segment.ts `scan`; treat it as a receipt anyway.
    segs.push(s.role ? s : { ...s, role: 'receive_stock' });
  }

  // Doubled numbers ("Parle-G fifty fifty") are never a quantity.
  for (const s of segs) {
    if (!isReceipt(s)) continue;
    const n = repeatedNumber(s.raw);
    if (n === null) continue;
    setDoubt(s);
    const extra = doubledNameItems(n, shop).filter((o) => !s.candidates.some((c) => c.shop_product_id === o.shop_product_id));
    if (extra.length) s.doubt_options = extra;
  }

  // One product named twice is one item.
  const kept: SegmentInfo[] = [];
  for (const s of segs) {
    if (isReceipt(s) && named(s)) {
      const twin = kept.find((k): k is ItemSegmentInfo => isReceipt(k) && named(k) && samePhrase(k, s));
      if (twin) {
        mergeQty(twin, s);
        if (s.expiry && !twin.expiry) twin.expiry = s.expiry;
        twin.raw = `${twin.raw}, ${s.raw}`;
        continue;
      }
    }
    kept.push(s);
  }
  segs = kept;

  const namedReceipts = segs.filter((s): s is ItemSegmentInfo => isReceipt(s) && named(s));
  // A bare number belongs to the one product named in the same breath ("Parle-G, ninety rupees, ten").
  if (namedReceipts.length === 1) {
    const target = namedReceipts[0] as ItemSegmentInfo;
    segs = segs.filter((s) => {
      if (s === target || !isReceipt(s) || !bareQty(s)) return true;
      mergeQty(target, s);
      if (s.expiry && !target.expiry) target.expiry = s.expiry;
      return false;
    });
  }

  // Only a rate / an expiry, no item: with a camera, a receipt of "this" for the camera to name.
  const anyItem = segs.some((s) => isItem(s) && (s.role === 'receive_stock' || s.role === 'add_product' || s.role === 'stock_query'));
  const priceOnly = segs.some((s) => isItem(s) && s.role === 'set_price' && !(s.product_phrase ?? '').trim());
  if (!anyItem && priceOnly && opts.hasCamera) {
    const first = segs.find(isItem);
    segs.unshift({
      type: 'item',
      index: first ? first.index : 0,
      raw: '',
      quantity: { value: 1, unit: null, explicit: false },
      size_hint: null,
      candidates: [],
      product_phrase: '',
      role: 'receive_stock',
      deictic: true,
    });
  }
  return { segments: segs, dropped, namedReceipts };
}

function candidateFor(item: CatalogueItem, qty: number): CandidateLine {
  return {
    shop_product_id: item.shop_product_id,
    product_id: item.product_id,
    label: labelOf(item),
    score: 1,
    source: 'alias_exact',
    locked: true,
    in_stock: item.stock > 0,
    qty,
    unit: item.is_loose ? item.unit : 'pcs',
    price_paise: item.price_paise,
  };
}

/**
 * A barcode of an item of this shop while products were named. Agrees with the one named receipt
 * that offered it -> that receipt is locked to the barcode's pack ("Parle-G" + the 130 g barcode =
 * the 130 g pack). Disagrees with the only named receipt -> `conflict`, validate.ts asks which.
 * Several named items and none is the barcode's: the barcode is not used.
 */
export function applyScanBarcode(namedReceipts: readonly ItemSegmentInfo[], item: CatalogueItem): 'agree' | 'conflict' | 'unused' {
  const offering = namedReceipts.filter((s) => s.candidates.some((c) => c.shop_product_id === item.shop_product_id));
  if (offering.length === 1) {
    const s = offering[0] as ItemSegmentInfo;
    const qty = s.quantity.explicit ? s.quantity.value : 1;
    s.candidates = [candidateFor(item, qty)];
    delete s.weak;
    return 'agree';
  }
  if (offering.length === 0 && namedReceipts.length === 1) {
    const s = namedReceipts[0] as ItemSegmentInfo;
    s.conflict = candidateFor(item, s.quantity.explicit ? s.quantity.value : 1);
    return 'conflict';
  }
  return 'unused';
}

/**
 * A rate said with no product words ("ninety rupees") goes to the one item of this utterance:
 * a named or camera-locked receipt (set_price for it), or a new item read from the photo (its price
 * field). With no such item it is left alone (validate.ts uses context.last_action, as before).
 */
export function bindScanPrices(segments: SegmentInfo[]): void {
  const targets = segments.filter(
    (s): s is ItemSegmentInfo => isItem(s) && ((s.role === 'receive_stock' && (named(s) || s.candidates.length > 0)) || (s.role === 'add_product' && !!s.new_product?.name)),
  );
  if (targets.length !== 1) return;
  const target = targets[0] as ItemSegmentInfo;
  for (let k = segments.length - 1; k >= 0; k--) {
    const s = segments[k] as SegmentInfo;
    if (!isItem(s) || s.role !== 'set_price' || (s.product_phrase ?? '').trim() || s.price_paise === undefined) continue;
    if (target.role === 'add_product' && target.new_product) {
      target.new_product.price_paise = s.price_paise;
      segments.splice(k, 1);
      continue;
    }
    s.product_phrase = target.product_phrase ?? '';
    s.candidates = target.candidates.map((c) => ({ ...c }));
  }
}

/** Last line of defence on the server: anything bill-shaped is dropped; a chip never adds to a bill. */
export function scanIntents(intents: readonly Intent[], notes: string[]): Intent[] {
  const out: Intent[] = [];
  for (const i of intents) {
    if (!SCAN_ALLOWED.has(i.type)) {
      notes.push(`scan: dropped ${i.type}`);
      continue;
    }
    if (i.type === 'ask_clarification' && (i.then === 'add_items' || i.then === 'set_qty')) {
      const { bill_no: _bill, ...rest } = i;
      out.push({ ...rest, then: 'receive_stock' });
      continue;
    }
    out.push(i);
  }
  return out;
}
