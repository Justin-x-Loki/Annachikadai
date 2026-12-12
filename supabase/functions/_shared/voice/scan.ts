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
//
// Scan follow-up (second webcam test: every spoken answer to a question was read as a new sentence):
//  - context.pending says which question is on screen; `applyPending` lets the next utterance answer it:
//    qty_for + only a number -> that item with that number; which + an ordinal ("the first one",
//    "mudhalavadhu", "pehla wala") -> that chip; which + a product and no number -> the question's
//    number / barcode; which + only a number -> the same question with the new number. A product with
//    its own number ignores pending. Ordinals are cut out of the text first (`extractOrdinal`), so
//    "The first one" is never an item.
//  - a generic product word that fits several catalogue items ("milk") is never written on its own
//    (`markGeneric`): the owner is asked which, with the number carried.
//  - never more than 2 questions for one utterance (pipeline.ts caps it, kind 'scan_one').
import type { Choice, Intent, IntentType } from '../contracts/intents.ts';
import type { CatalogueItem } from '../contracts/types.ts';
import type { VoiceContext } from '../contracts/voice.ts';
import { labelOf, phoneticKey } from '../lang/match.ts';
import { productWords } from '../lang/normalise.ts';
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

// ---- ordinals ("the first one", "mudhalavadhu", "pehla wala", "number two") -------------------
const ORDINAL_WORDS: Readonly<Record<string, number>> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5,
  mudhal: 1, mudhalavadhu: 1, mudhalavathu: 1, mudhalvadhu: 1, modhal: 1, modhalavadhu: 1, mudhalla: 1,
  rendavadhu: 2, randavadhu: 2, rendavathu: 2, irandavadhu: 2, moonavadhu: 3, munavadhu: 3, moonavathu: 3, naalavadhu: 4, anjavadhu: 5,
  pehla: 1, pehli: 1, pehle: 1, pahla: 1, pahli: 1, doosra: 2, dusra: 2, doosri: 2, dusri: 2, doosre: 2, teesra: 3, tisra: 3, teesri: 3, chautha: 4, chauthi: 4,
};
const ORDINAL_TAIL = ['one', 'onnu', 'wala', 'wali', 'wale', 'waala', 'vala', 'option', 'item', 'choice', 'thing'];
const POSITION_WORDS = ['number', 'option', 'choice', 'no'];
const POSITION_NUMBERS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5, onnu: 1, rendu: 2, moonu: 3, ek: 1, do: 2, teen: 3, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5 };
const alt = (xs: readonly string[]): string => [...xs].sort((a, b) => b.length - a.length).join('|');
const ORDINAL_RE = new RegExp(`\\b(?:the\\s+)?(${alt(Object.keys(ORDINAL_WORDS))})(?:\\s+(?:${alt(ORDINAL_TAIL)}))?\\b`, 'gi');
const POSITION_RE = new RegExp(`\\b(?:the\\s+)?(?:${alt(POSITION_WORDS)})\\s+(${alt(Object.keys(POSITION_NUMBERS))})\\b`, 'gi');

/**
 * Scan sheet: an ordinal ("the first one", "mudhalavadhu", "pehla wala", "number two", "option one")
 * is a pick of a chip, never an item. Returns the text with every ordinal cut out (a comma in its
 * place, so the rest stays a separate piece) and the first ordinal heard (1-based), or null.
 */
export function extractOrdinal(text: string): { text: string; ordinal: number | null } {
  let ordinal: number | null = null;
  const take = (n: number | undefined): string => {
    if (ordinal === null && n !== undefined) ordinal = n;
    return ', ';
  };
  const out = text
    .replace(POSITION_RE, (_m, w: string) => take(POSITION_NUMBERS[w.toLowerCase()]))
    .replace(ORDINAL_RE, (_m, w: string) => take(ORDINAL_WORDS[w.toLowerCase()]));
  return { text: ordinal === null ? text : out, ordinal };
}

// ---- generic product words ("milk" fits five items) ---------------------------------------------
const wordKeys = (text: string): string[] => productWords(text).map((w) => phoneticKey(w)).filter(Boolean);

/**
 * Scan sheet: a product phrase whose every word fits items of two or more different products
 * ("milk": Aavin Milk, Amul Taaza Milk, Milk Bikis, Dairy Milk) is not certain, even when an alias
 * names one of them ("milk" = Aavin Milk in the seed). Saying an item's whole name is.
 * Returns the catalogue items that fit (in catalogue order), or null when the phrase is specific.
 */
export function genericFits(phrase: string, catalogue: readonly CatalogueItem[]): CatalogueItem[] | null {
  const said = wordKeys(phrase);
  if (said.length === 0) return null;
  const fits: CatalogueItem[] = [];
  const families = new Set<string>();
  for (const c of catalogue) {
    const name = wordKeys(c.name);
    if (!said.every((w) => name.includes(w))) continue;
    fits.push(c);
    families.add(name.join(' '));
  }
  if (families.size < 2) return null;
  // The whole name of one of them ("Amul Gold Milk") is specific.
  if (families.has(said.join(' '))) return null;
  return fits;
}

function lineFor(item: CatalogueItem, qty: number, score: number, locked: boolean): CandidateLine {
  return {
    shop_product_id: item.shop_product_id,
    product_id: item.product_id,
    label: labelOf(item),
    score,
    source: 'fuzzy',
    ...(locked ? { locked: true } : {}),
    in_stock: item.stock > 0,
    qty,
    unit: item.is_loose ? item.unit : 'pcs',
    price_paise: item.price_paise,
  };
}

/** Generic phrases lose their lock and offer every item they fit (the "which one?" chips). */
function markGeneric(segs: readonly SegmentInfo[], shop: ShopLang): void {
  for (const s of segs) {
    if (!isReceipt(s) || !named(s) || s.conflict) continue;
    const fits = genericFits(s.product_phrase ?? '', shop.catalogue);
    if (!fits) continue;
    const qty = s.quantity.explicit ? s.quantity.value : 1;
    s.candidates = s.candidates.map(({ locked: _l, ...c }) => ({ ...c, score: Math.min(c.score, 0.7) }));
    for (const f of fits) if (!s.candidates.some((c) => c.shop_product_id === f.shop_product_id)) s.candidates.push(lineFor(f, qty, 0.6, false));
    s.generic = true;
  }
}

// ---- answering the question on screen (context.pending) -----------------------------------------
export type ScanPending = NonNullable<VoiceContext['pending']>;

/** Points a receipt at one item: certain, with the number when one is known (else "How many?"). */
function lockTo(s: ItemSegmentInfo, item: CatalogueItem, qty: number | null, extra: { gtin?: string; expiry?: string | null }): void {
  s.candidates = [lineFor(item, qty ?? 1, 1, true)];
  s.product_phrase = labelOf(item);
  s.deictic = false;
  s.quantity = qty !== null ? { value: qty, unit: null, explicit: true } : { ...s.quantity, explicit: false };
  delete s.weak;
  delete s.generic;
  if (extra.expiry && !s.expiry) s.expiry = extra.expiry;
  if (extra.gtin) s.pending_gtin = extra.gtin;
}

/** The number heard in a receipt, when it can be trusted. */
const heardQty = (s: ItemSegmentInfo): number | null => (s.quantity.explicit && !s.qty_doubt && !s.qty_suspect ? s.quantity.value : null);

function receiptAt(segs: SegmentInfo[], index: number): ItemSegmentInfo {
  const s: ItemSegmentInfo = { type: 'item', index, raw: '', quantity: { value: 1, unit: null, explicit: false }, size_hint: null, candidates: [], product_phrase: '', role: 'receive_stock' };
  segs.unshift(s);
  return s;
}

/**
 * The utterance answers the question on screen (see the file header). Mutates `segs`; returns a
 * note for the diagnostics, or null when pending did not apply.
 */
export function applyPending(segs: SegmentInfo[], shop: ShopLang, pending: ScanPending | undefined, ordinal: number | null): string | null {
  if (!pending) return null;
  const receipts = segs.filter(isReceipt);
  if (segs.some((s) => isItem(s) && (s.role === 'add_product' || s.role === 'stock_query'))) return null;
  const namedR = receipts.filter(named);
  const unnamed = receipts.filter((s) => !named(s));
  const lone = unnamed[0];
  // Only a number (a doubtful one too: "fifty fifty" asks that item's quantity again).
  const onlyNumber = namedR.length === 0 && unnamed.length === 1 && lone !== undefined && (lone.quantity.explicit || lone.qty_doubt === true) && ordinal === null;

  const q = pending.qty_for;
  const qItem = q ? shop.byId.get(q.shop_product_id) : undefined;
  if (q && qItem && onlyNumber) {
    const s = unnamed[0] as ItemSegmentInfo;
    lockTo(s, qItem, heardQty(s), { gtin: q.gtin, expiry: q.expiry });
    return `pending qty_for ${qItem.shop_product_id}: ${heardQty(s) ?? 'doubtful number'}`;
  }

  const w = pending.which;
  if (!w) return null;
  const options = w.options.flatMap((id) => {
    const item = shop.byId.get(id);
    return item ? [item] : [];
  });
  if (options.length === 0) return null;
  const extra = { gtin: w.gtin, expiry: w.expiry };
  const wQty = w.qty !== undefined && w.qty > 0 ? w.qty : null;

  if (ordinal !== null && namedR.length === 0) {
    const pick = options[ordinal - 1];
    if (!pick) return null;
    const s = unnamed[0] ?? receiptAt(segs, segs[0]?.index ?? 0);
    lockTo(s, pick, (unnamed[0] ? heardQty(unnamed[0]) : null) ?? wQty, extra);
    return `pending which: ordinal ${ordinal} -> ${pick.shop_product_id}`;
  }
  if (namedR.length === 1) {
    const s = namedR[0] as ItemSegmentInfo;
    const ids = s.candidates.map((c) => c.shop_product_id);
    let note = 'pending which: product named';
    if (ordinal !== null) {
      // "The first one, Britannia Milk Pickies": the chip at that position if the words offered it,
      // else the words' best guess if it is one of the chips.
      const byPos = options[ordinal - 1];
      const pick = byPos && ids.includes(byPos.shop_product_id) ? byPos : options.find((o) => o.shop_product_id === ids[0]);
      if (pick) {
        lockTo(s, pick, heardQty(s), {});
        note = `pending which: ordinal ${ordinal} + words -> ${pick.shop_product_id}`;
      }
    }
    if (!s.quantity.explicit && !s.qty_doubt && wQty !== null) {
      s.quantity = { value: wQty, unit: null, explicit: true };
      for (const c of s.candidates) c.qty = wQty;
      note += `, qty ${wQty} from the question`;
    }
    // Only the question's own number travels with its barcode: a product named with a new number is a new receipt.
    if (heardQty(s) === wQty || !s.quantity.explicit) {
      if (extra.gtin) s.pending_gtin = extra.gtin;
      if (extra.expiry && !s.expiry) s.expiry = extra.expiry;
    }
    return note;
  }
  if (onlyNumber) {
    // Only a number: the same question with the new number (one chip left = that item).
    const s = unnamed[0] as ItemSegmentInfo;
    const qty = heardQty(s);
    if (options.length === 1) {
      lockTo(s, options[0] as CatalogueItem, qty, extra);
      return `pending which: only option ${options[0]?.shop_product_id}`;
    }
    s.candidates = options.map((o, k) => lineFor(o, qty ?? 1, 0.6 - k * 0.01, false));
    s.product_phrase = labelOf(options[0] as CatalogueItem);
    s.deictic = false;
    if (extra.expiry && !s.expiry) s.expiry = extra.expiry;
    if (extra.gtin) s.pending_gtin = extra.gtin;
    return `pending which: question again with qty ${qty ?? '?'}`;
  }
  return null;
}

export interface ScanPrep {
  segments: SegmentInfo[];
  /** Commands that were dropped (for diagnostics / the "scanning stock" line). */
  dropped: string[];
  /** Receipts named by product words, after merging repeats. */
  namedReceipts: ItemSegmentInfo[];
  /** What context.pending did (diagnostics). */
  pending?: string;
}

/**
 * Rewrites the segments of a scan-mode utterance (see the file header). `hasCamera`: the request
 * carries a photo or a valid barcode, so an utterance that names no product (only a rate or an
 * expiry) still gets a receipt for the camera to name.
 */
export function prepareScan(
  input: readonly SegmentInfo[],
  shop: ShopLang,
  opts: { hasCamera: boolean; pending?: ScanPending; ordinal?: number | null },
): ScanPrep {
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
    // "Britannia fifty fifty" = the shop's "Britannia 50-50" (segments.ts): the numbers are its name.
    if (!isReceipt(s) || s.number_named) continue;
    const n = repeatedNumber(s.raw);
    if (n === null) continue;
    setDoubt(s);
    const inName = doubledNameItems(n, shop);
    const extra = inName.filter((o) => !s.candidates.some((c) => c.shop_product_id === o.shop_product_id));
    if (extra.length) s.doubt_options = extra;
    // "Britannia fifty fifty" and no item is called "50-50": a name the shop may not have (bug 1
    // audit): never locked onto another Britannia item, the question offers "new item".
    if (inName.length === 0 && named(s)) {
      s.candidates = s.candidates.map(({ locked: _l, ...c }) => ({ ...c, score: Math.min(c.score, 0.7) }));
      s.name_number = true;
    }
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
  markGeneric(segs, shop);

  const namedFirst = segs.filter((s): s is ItemSegmentInfo => isReceipt(s) && named(s));
  // A bare number belongs to the one product named in the same breath ("Parle-G, ninety rupees, ten").
  if (namedFirst.length === 1) {
    const target = namedFirst[0] as ItemSegmentInfo;
    segs = segs.filter((s) => {
      if (s === target || !isReceipt(s) || !bareQty(s)) return true;
      mergeQty(target, s);
      if (s.expiry && !target.expiry) target.expiry = s.expiry;
      return false;
    });
  }
  const pendingNote = applyPending(segs, shop, opts.pending, opts.ordinal ?? null);
  const namedReceipts = segs.filter((s): s is ItemSegmentInfo => isReceipt(s) && named(s));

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
  return { segments: segs, dropped, namedReceipts, ...(pendingNote ? { pending: pendingNote } : {}) };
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

/** Most questions one scan-sheet utterance may get; more = one "say one item at a time". */
export const MAX_SCAN_QUESTIONS = 2;

/** More than MAX_SCAN_QUESTIONS questions become one "say one item at a time" (certain receipts stay). */
export function capScanQuestions(intents: readonly Intent[], question: string, spoken: string, notes: string[]): Intent[] {
  const asks = intents.filter((i) => i.type === 'ask_clarification');
  if (asks.length <= MAX_SCAN_QUESTIONS) return [...intents];
  notes.push(`scan: ${asks.length} questions -> one "say one item at a time"`);
  return [...intents.filter((i) => i.type !== 'ask_clarification'), { type: 'ask_clarification', question, options: [], spoken_phrase: spoken, then: 'receive_stock' }];
}

/** A product word this short that only fuzzy-matched weakly ("can" ~ "chana") is not a product attempt. */
const SHORT_WORD = 4;

/**
 * Scan sheet small talk: true when nothing in the utterance is a quantity, a rate, an expiry, a new
 * item, a product attempt, or an item the camera named, and nothing was resolved. The line is drawn
 * at the words left after the scan filler is dropped (segment.ts): no content word left (only
 * "this" / the barcode / chat words), or content words that are all short (<= 4 letters) and only
 * weakly fuzzy-matched (no alias hit, best score < 0.75). Anything else ("Britannia kutte", "milk
 * pickies", an unknown word) is a product attempt and keeps its "which one?" chips.
 */
export function isScanChatter(segments: readonly SegmentInfo[], intents: readonly Intent[]): boolean {
  if (intents.some((i) => i.type !== 'ask_clarification')) return false;
  for (const s of segments) {
    if (s.type === 'command') return false;
    if (s.quantity.explicit || s.qty_doubt || s.price_paise !== undefined || s.expiry || s.role === 'add_product' || s.role === 'set_price' || s.role === 'stock_query') return false;
    if (s.candidates.some((c) => c.locked) || s.conflict) return false; // the barcode / photo named it
    if (s.deictic || !(s.product_phrase ?? '').trim()) continue;
    const ws = productWords(s.product_phrase ?? '');
    const weakShort =
      ws.length > 0 && ws.every((w) => w.length <= SHORT_WORD) && !s.candidates.some((c) => c.source !== 'fuzzy' || c.score >= 0.75);
    if (!weakShort) return false;
  }
  return true;
}
