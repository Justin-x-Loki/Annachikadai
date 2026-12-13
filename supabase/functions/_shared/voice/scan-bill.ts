// Scan to bill: the scan sheet opened from the counter's camera button (context.mode 'scan' +
// context.scan_target 'bill'). Deterministic, no text LLM, no photo read.
//
// The guard against the old bug (speech in the scan sheet became random bill lines) is that a line
// can be added ONLY for the item the request's barcode names (a barcode linked to an item of THIS
// shop). Speech alone never adds anything here, whatever is said:
//  - known barcode + a quantity ("ten", "add ten of these to bill one", "idhu pathu bill onnukku add
//    pannikko", "rendu")                   -> add_items for that item (switch_bill first when a bill
//                                              was named: "bill N"; "order N" counts as "bill N" here,
//                                              the speech service keeps writing "order one")
//  - known barcode, no / doubtful quantity  -> "How many?" (the app shows +1 / +2 / … chips; the
//                                              answer comes back as context.pending.qty_for)
//  - known barcode + a quantity over 200    -> "big number, tap to confirm" (the chip carries it)
//  - known barcode + words naming another item -> the barcode / words conflict question, nothing added
//  - unknown barcode                        -> "Not in your shop yet. Add it from Stock first."
//  - no barcode                             -> "Point the camera at the barcode."
//  - bill commands (close, paid, cancel …)  -> dropped, as in the stock sheet
// receive_stock / set_price / add_product are never produced here.
import type { Choice, Intent } from '../contracts/intents.ts';
import type { BillNo, CatalogueItem, Language } from '../contracts/types.ts';
import type { VoiceContext } from '../contracts/voice.ts';
import { labelOf, phoneticKey } from '../lang/match.ts';
import { productWords } from '../lang/normalise.ts';
import { readNumberAt } from '../lang/owner-phrases.ts';
import { fixBillHomophones, normaliseBillRefs } from '../lang/prenormalise.ts';
import { clarifyText } from './echo-text.ts';
import { repeatedNumber } from './scan.ts';
import { buildSegments, type ShopLang } from './segments.ts';
import { wordLike } from './number-names.ts';
import type { CandidateLine, ItemSegmentInfo } from './types.ts';
import { MAX_ITEM_QTY, qtyTooLarge } from './validate.ts';

const BILL_NUMBER: Readonly<Record<string, BillNo>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, onnu: 1, oru: 1, rendu: 2, randu: 2, moonu: 3, munu: 3, naalu: 4, nalu: 4, anju: 5,
  ek: 1, do: 2, teen: 3, chaar: 4, char: 4, paanch: 5, panch: 5, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5,
};
const NUM_ALT = Object.keys(BILL_NUMBER).sort((a, b) => b.length - a.length).join('|');
/** "bill one", "bill number 2", "bill onnukku", "bill 1 la", "order one" (= bill one in this sheet). */
const BILL_RE = new RegExp(`\\b(?:bill|bil|beel|bills|order|oder)\\s*(?:number\\s+|no\\.?\\s+|num\\s+)?(${NUM_ALT})(?:-?(?:ukku|kku|ku|ko|ke|la|le|kaga))?(?:\\s+(?:ukku|kku|ku|ko|ke|la|le|mein|me|pe|par))?\\b`, 'gi');

/** The bill named in the sentence (last one wins) and the sentence without it. */
export function extractBillNo(input: string): { text: string; bill_no: BillNo | null } {
  let bill: BillNo | null = null;
  // "bill two-kku", "bill onnukku", "rendavadhu bill", "bill to" -> "bill N" first (prenormalise.ts).
  const text = normaliseBillRefs(fixBillHomophones(input));
  const out = text.replace(BILL_RE, (_m, n: string) => {
    bill = BILL_NUMBER[n.toLowerCase()] ?? bill;
    return ' , ';
  });
  return { text: bill === null ? input : out, bill_no: bill };
}

export interface ScanBillArgs {
  text: string;
  /** The request's barcode (canonical), or null. */
  gtin: string | null;
  context: VoiceContext;
  shop: ShopLang;
  language: Language;
  today: string;
  /** Shop-filtered barcode lookup (catalogue-cache findByGtin). */
  lookup(gtin: string): Promise<CatalogueItem | null>;
}

export interface ScanBillResult {
  intents: Intent[];
  notes: string[];
  barcode?: { status: 'hit' | 'unknown' | 'conflict' | 'invalid' | 'unused'; gtin?: string; shop_product_id?: string };
}

const ask = (language: Language, kind: Parameters<typeof clarifyText>[1], spoken: string, extra: Partial<Extract<Intent, { type: 'ask_clarification' }>> = {}): Intent => ({
  type: 'ask_clarification',
  question: clarifyText(language, kind),
  options: [],
  spoken_phrase: spoken,
  then: 'add_items',
  ...extra,
});

export async function scanBillIntents(a: ScanBillArgs): Promise<ScanBillResult> {
  const notes: string[] = [];
  const spoken = a.text;
  const billed = extractBillNo(a.text);
  const billNo = billed.bill_no;
  const built = buildSegments(billed.text, a.shop, { mode: 'owner', today: a.today, scan: true });
  const commands = built.segments.filter((s) => s.type === 'command');
  if (commands.length) notes.push(`scan bill: dropped ${commands.map((c) => (c.type === 'command' ? c.command.kind : '')).join(', ')}`);
  const items = built.segments.filter((s): s is ItemSegmentInfo => s.type === 'item' && (s.role === 'receive_stock' || s.role === undefined));

  // The number heard: one value, said once (or twice the same in separate pieces). A doubled number
  // ("ten ten", "fifty fifty") or two different numbers is never written.
  const values: number[] = [];
  let doubt = false;
  for (const s of items) {
    // "Britannia fifty fifty rendu" with a "Britannia 50-50" in the shop: the numbers are its name,
    // the quantity is only the separate number (segments.ts / number-names.ts).
    if (s.number_named) {
      if (s.qty_doubt) doubt = true;
      else if (s.quantity.explicit) values.push(s.quantity.value);
      continue;
    }
    if (repeatedNumber(s.raw) !== null) doubt = true;
    // Every number of the segment (bare numbers of several pieces are merged into one segment).
    const w = s.raw.toLowerCase().split(/[\s,;]+/).map((x) => x.replace(/[^a-z0-9.ऀ-෿]/g, '')).filter(Boolean);
    let found = false;
    for (let i = 0; i < w.length; ) {
      const n = readNumberAt(w, i);
      if (!n) {
        i++;
        continue;
      }
      values.push(n.value);
      found = true;
      i += n.len;
    }
    if (!found && s.quantity.explicit) values.push(s.quantity.value);
  }
  if (new Set(values).size > 1) doubt = true;
  const qty = !doubt && values.length > 0 ? (values[0] as number) : null;

  // The item: the barcode's, or the "How many?" question this answers (its barcode re-checked).
  let item: CatalogueItem | null = null;
  let barcode: ScanBillResult['barcode'];
  if (a.gtin) {
    item = await a.lookup(a.gtin);
    barcode = item ? { status: 'hit', gtin: a.gtin, shop_product_id: item.shop_product_id } : { status: 'unknown', gtin: a.gtin };
  }
  // Reliability fix 3: only words that name an item CONFIDENTLY count as naming one. Leftovers that
  // only fuzzy-match weakly ("paatha" ~ Tata, "item" ~ Salt Lite) are dropped, and words that describe
  // the barcode's own item ("Britannia", "fifty fifty") are agreement, never a conflict.
  const named = items.filter((s) => !s.deictic && (s.product_phrase ?? '').trim().length > 0 && namesConfidently(s, item, notes));
  const onlyNumber = named.length === 0 && (qty !== null || doubt);
  const q = a.context.pending?.qty_for;
  let pendingBill: BillNo | null = null;
  if (q && onlyNumber && (!item || item.shop_product_id === q.shop_product_id)) {
    const viaPending = item ?? (q.gtin ? await a.lookup(q.gtin) : null);
    if (viaPending && viaPending.shop_product_id === q.shop_product_id) {
      item = viaPending;
      pendingBill = (q.bill_no ?? null) as BillNo | null;
      notes.push(`scan bill: answers "How many?" for ${item.shop_product_id}`);
    } else {
      notes.push('scan bill: pending item is not the one its barcode names, ignored');
    }
  }
  const bill = billNo ?? pendingBill;
  const billField = bill !== null ? { bill_no: bill } : {};

  if (!item) {
    if (a.gtin) {
      notes.push(`scan bill: barcode ${a.gtin} is not linked to an item of this shop`);
      return { intents: [ask(a.language, 'scan_bill_unknown', spoken)], notes, barcode };
    }
    const onlyCommands = commands.length > 0 && items.length === 0;
    notes.push('scan bill: no barcode, nothing added');
    return { intents: [ask(a.language, onlyCommands ? 'scan_bill_only' : 'scan_bill_point', spoken)], notes, barcode };
  }
  const label = labelOf(item);
  const mine: Choice = { shop_product_id: item.shop_product_id, label };

  // Words naming a different item than the barcode: ask, never add.
  const others: Choice[] = [];
  for (const s of named) {
    const usable = s.candidates.filter((c) => confident(c, contentWords(s).length));
    if (usable.length === 0 || usable.some((c) => c.shop_product_id === item.shop_product_id)) continue;
    for (const c of usable) if (!others.some((o) => o.shop_product_id === c.shop_product_id)) others.push({ shop_product_id: c.shop_product_id, label: c.label });
  }
  if (others.length > 0) {
    notes.push(`scan bill: barcode names ${label}, words name something else`);
    if (barcode) barcode = { ...barcode, status: 'conflict' };
    return { intents: [ask(a.language, 'scan_which', spoken, { options: [mine, ...others].slice(0, 5), ...(qty !== null && !qtyTooLarge(qty, null) ? { qty } : {}), ...billField })], notes, barcode };
  }

  const unit = item.is_loose ? item.unit : 'pcs';
  if (qty === null) {
    notes.push(`scan bill: ${doubt ? 'doubtful' : 'no'} quantity for ${label}`);
    return { intents: [ask(a.language, 'scan_bill_qty', spoken, { options: [mine], ...billField })], notes, barcode };
  }
  if (qtyTooLarge(qty, null, MAX_ITEM_QTY)) {
    notes.push(`scan bill: quantity ${qty} needs a confirm`);
    return { intents: [ask(a.language, 'scan_big', spoken, { options: [mine], qty, ...billField })], notes, barcode };
  }
  const add: Intent = { type: 'add_items', items: [{ shop_product_id: item.shop_product_id, qty, unit, spoken: label, confidence: 1 }] };
  // Same shape as the counter: "Bill 2, Maggi" = switch_bill then add_items to the (now) active bill.
  return { intents: bill !== null ? [{ type: 'switch_bill', bill_no: bill }, add] : [add], notes, barcode };
}

/** Words of a segment that can name a product (longer than 2 letters). */
function contentWords(s: ItemSegmentInfo): string[] {
  return productWords(s.product_phrase ?? '').filter((w) => w.length > 2 && !/^\d/.test(w));
}

/** A candidate named confidently: an exact name / alias, a lock, or a strong match on 2+ words / one
 *  long distinctive word. */
export function confident(c: CandidateLine, words: number): boolean {
  if (c.locked || c.source === 'alias_exact') return true;
  return c.score >= 0.75 && (words >= 2 || c.score >= 0.82);
}

/** The words name some item confidently, and not just the barcode's own item. */
function namesConfidently(s: ItemSegmentInfo, item: CatalogueItem | null, notes: string[]): boolean {
  const words = contentWords(s);
  if (words.length === 0) return false;
  if (item) {
    const keys = productWords(`${item.name} ${item.brand ?? ''}`).map((w) => phoneticKey(w));
    if (words.every((w) => keys.some((k) => wordLike(phoneticKey(w), k)))) return false; // describes the barcode's item
  }
  if (!s.candidates.some((c) => confident(c, words.length))) {
    notes.push(`scan bill: "${s.product_phrase}" names nothing confidently, ignored`);
    return false;
  }
  return true;
}

/** What the server may send for the bill target (defence in depth over the rules above). */
export function scanBillSafe(intents: readonly Intent[], notes: string[]): Intent[] {
  return intents.filter((i) => {
    const ok = i.type === 'add_items' || i.type === 'switch_bill' || i.type === 'ask_clarification';
    if (!ok) notes.push(`scan bill: dropped ${i.type}`);
    return ok;
  });
}
