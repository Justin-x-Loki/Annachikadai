// Validation of everything the LLM proposed. The LLM only proposes; nothing it says is trusted:
// every intent is zod-parsed, every product id must be one we offered, qty > 0, bill_no 1..5,
// the intent must be allowed in the mode. Anything invalid is downgraded to `ask_clarification`
// with the candidates as options, so the sale never hard-fails.
//
// Round 3 additions:
//  - Quantity cap: a bare number >= 1000, or any quantity > 200, is never an item quantity. The item
//    becomes a clarification instead of a line.
//  - Rescue path: when the request carries a catalogue digest (some segment was weak), an add_items id
//    from the digest is accepted for a weak segment, with confidence capped at 0.7 so it always
//    arrives as a "?" line with chips.
//  - Clarification questions are fixed localised strings (echo-text.ts), never LLM text, and carry at
//    least two options when the caller supplies fallback options.
//  - Hands-free loop: pickup_order / mark_paid / briefing come from segment.ts commands. Item segments
//    with a role (stock question, stock receipt; owner mode) are resolved here without the LLM:
//    query_stock for a usable match, receive_stock only for a locked match with a spoken quantity,
//    anything less certain becomes a clarification whose `then` says what the chip should do.
import { rankAlternatives } from './alt-rank.ts';
import type { ItemRole, NewProductDraft, ParsedQuantity } from '../contracts/lang.ts';
import type { Language, Unit } from '../contracts/types.ts';
import {
  AddProductIntent,
  IntentItemSchema,
  IntentSchema,
  PriceSchema,
  LOW_CONFIDENCE,
  ReceiveStockItemSchema,
  type Choice,
  type Intent,
  type IntentType,
  type ReceiveStockItem,
} from '../contracts/intents.ts';
import type { VoiceContext, VoiceMode } from '../contracts/voice.ts';
import { clarifyText, type ClarifyKind } from './echo-text.ts';
import type { PackDoubt } from './pack-doubt.ts';
import { intentTypesFor } from './tools.ts';
import type { CandidateLine, ProposedCall, SegmentInfo } from './types.ts';

const COMMAND_TYPES: readonly IntentType[] = [
  'switch_bill', 'close_bill', 'cancel_bill', 'mark_order_ready', 'pickup_order', 'mark_paid', 'briefing', 'navigate', 'query_expiring',
];
/** add_product: a name match this strong is the existing item, not a new one. */
export const EXISTING_MATCH_SCORE = 0.85;
/** set_price picked by price: the new rate must be within this factor of the current one. */
const PRICE_PICK_FACTOR = 2;
/** set_price on a certain item still asks when the rate moves more than this factor. */
const PRICE_JUMP_FACTOR = 3;
const MAX_NEAR_MATCHES = 3;
const MEASURE: ReadonlySet<Unit> = new Set<Unit>(['g', 'kg', 'ml', 'l']);
/** add_product alternatives ("Is this Surf Excel 500 g?"): matches at least this good. */
export const NEAR_MATCH_SCORE = 0.4;
const MAX_OPTIONS = 5;
const MAX_ALTERNATIVES = 4;
const MIN_OPTIONS = 2;

/** No bill line is ever more than this many packs / kg / litres. */
export const MAX_ITEM_QTY = 200;
/** A stock receipt can be bigger than a sale, but "4821 Surf aaya" is still a misheard order code. */
export const MAX_RECEIVE_QTY = 1000;
/** Packs of one product whose scores are this close all get a count in an owner stock answer. */
const QUERY_TIE_WINDOW = 0.05;
/** Confidence ceiling for a product the LLM picked from the catalogue digest. */
export const DIGEST_CONFIDENCE_CAP = 0.7;
/** A segment is weak (rescue path) when it has no candidate or its best score is below this. */
export const WEAK_SCORE = 0.5;

/** Line quantity in the cap's terms: grams / millilitres count as kg / l. */
export function qtyTooLarge(qty: number, unit: Unit | null, max = MAX_ITEM_QTY): boolean {
  return (unit === 'g' || unit === 'ml' ? qty / 1000 : qty) > max;
}

/** True when the number heard in a chunk cannot be an item quantity ("4821", "500 Maggi"). */
export function isSuspectQuantity(q: ParsedQuantity, max = MAX_ITEM_QTY): boolean {
  return q.explicit && qtyTooLarge(q.value, q.unit, max);
}

export interface PositionedIntent {
  intent: Intent;
  /** Spoken-order position (segment index) used to merge LLM intents with deterministic commands. */
  position: number;
}

export interface ValidateInput {
  mode: VoiceMode;
  calls: readonly ProposedCall[];
  segments: readonly SegmentInfo[];
  context: VoiceContext;
  /** Language of the fixed clarification strings (default 'en'). */
  language?: Language;
  /** Options used to pad a clarification to at least two chips: loose fuzzy matches, then common items. */
  fallbackOptions?: readonly Choice[];
  /** Catalogue digest (id -> label) sent to the LLM for weak segments. Absent = no rescue this request. */
  digest?: ReadonlyMap<string, string>;
  /** Round 4: the shop's brand names, to fill add_product.brand from the spoken name. */
  brands?: readonly string[];
  /** Scan-fix: the "Scan item" sheet is open (stock intake only; see scan.ts). */
  scan?: boolean;
  /** The words said (normalised): a cancel the model proposes must be named in them. */
  transcript?: string;
  /** Is this item sold in packs (never a fraction of one)? */
  isPacked?: (id: string) => boolean;
  /** The counter heard "new item" (pipeline.ts): an add_product never turns into a receipt. */
  keepNewItems?: boolean;
}

export interface ValidateResult {
  intents: PositionedIntent[];
  /** Human-readable reasons for every downgrade / drop (diagnostics only). */
  notes: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface Pool {
  /** id -> display label, for every id the LLM may use. */
  labels: Map<string, string>;
  /** id -> candidate-segment indices that offered it. */
  segmentsOf: Map<string, number[]>;
  /** Candidate lists per item segment, in spoken order. */
  lists: SegList[];
  language: Language;
  fallback: readonly Choice[];
  digest: ReadonlyMap<string, string> | null;
  /** Weak segments not yet claimed by a digest pick. */
  weakFree: SegList[];
  /** Segments already taken by an earlier add_items call (see claimPosition). */
  claimed: Set<number>;
  context: VoiceContext;
  brands: readonly string[];
  scan: boolean;
  keepNewItems: boolean;
  isPacked: (id: string) => boolean;
  /** Bill numbers said as bill references in this utterance ("bill 2", "bill two-la"). */
  billNumbers: Set<number>;
}

interface SegList {
  index: number;
  raw: string;
  candidates: CandidateLine[];
  suspect: boolean;
  weak: boolean;
  role: ItemRole | null;
  /** True when a number was actually spoken in the chunk. */
  explicitQty: boolean;
  price: number | null;
  otherPack: boolean;
  partRate: boolean;
  expiry: string | null;
  newProduct: NewProductDraft | null;
  deictic: boolean;
  productPhrase: string;
  /** The number heard (quantity.value). */
  spokenQty: number;
  /** Scan-fix: see ItemSegmentInfo.qty_doubt / doubt_options / conflict. */
  doubt: boolean;
  doubtOptions: Choice[];
  conflict: CandidateLine | null;
  /** Scan: see ItemSegmentInfo.generic / name_number. */
  generic: boolean;
  nameNumber: boolean;
  /** The unit spoken with the number ("200 gram" -> 'g'), or null. */
  spokenUnit: Unit | null;
  /** See ItemSegmentInfo.pack_doubt. */
  packDoubt: PackDoubt | null;
}

function buildPool(input: ValidateInput): Pool {
  const { segments, context: ctx } = input;
  const labels = new Map<string, string>();
  const segmentsOf = new Map<string, number[]>();
  const lists: Pool['lists'] = [];
  for (const s of segments) {
    if (s.type !== 'item') continue;
    lists.push({
      index: s.index,
      raw: s.raw,
      candidates: s.candidates,
      suspect: s.qty_suspect === true,
      weak: s.weak === true,
      role: s.role ?? null,
      explicitQty: s.quantity.explicit,
      price: s.price_paise ?? null,
      otherPack: s.other_pack === true,
      partRate: s.part_rate === true,
      expiry: s.expiry ?? null,
      newProduct: s.new_product ?? null,
      deictic: s.deictic === true,
      productPhrase: s.product_phrase ?? '',
      spokenQty: s.quantity.value,
      doubt: s.qty_doubt === true,
      doubtOptions: s.doubt_options ?? [],
      conflict: s.conflict ?? null,
      generic: s.generic === true,
      nameNumber: s.name_number === true,
      spokenUnit: s.quantity.unit,
      packDoubt: s.pack_doubt ?? null,
    });
    for (const c of s.candidates) {
      labels.set(c.shop_product_id, c.label);
      // Stock questions / receipts are resolved separately: they never position a bill intent.
      if (!s.role) segmentsOf.set(c.shop_product_id, [...(segmentsOf.get(c.shop_product_id) ?? []), s.index]);
    }
  }
  // Lines already on the bills / cart are valid targets for remove_item / set_qty.
  const ctxLines = [...(ctx.bill_lines ?? []).flatMap((b) => b.lines), ...(ctx.cart ?? [])];
  for (const l of ctxLines) if (!labels.has(l.shop_product_id)) labels.set(l.shop_product_id, l.name);
  return {
    labels,
    segmentsOf,
    lists,
    language: input.language ?? 'en',
    fallback: input.fallbackOptions ?? [],
    digest: input.digest ?? null,
    weakFree: lists.filter((l) => l.weak && !l.suspect && !l.role),
    claimed: new Set(),
    context: ctx,
    brands: input.brands ?? [],
    scan: input.scan === true,
    keepNewItems: input.keepNewItems === true,
    isPacked: input.isPacked ?? (() => false),
    billNumbers: new Set(
      segments.flatMap((s) =>
        s.type === 'command' && (s.command.kind === 'switch_bill' || s.command.kind === 'close_bill' || s.command.kind === 'cancel_bill') && s.command.bill_no ? [s.command.bill_no as number] : [],
      ),
    ),
  };
}

/** At least MIN_OPTIONS chips: the segment's own options first, then the fallback list. */
function padOptions(own: readonly Choice[], fallback: readonly Choice[]): Choice[] {
  const out = own.slice(0, MAX_OPTIONS);
  if (out.length >= MIN_OPTIONS) return out;
  const target = out.length === 0 ? MAX_OPTIONS : MIN_OPTIONS;
  for (const f of fallback) {
    if (out.length >= target) break;
    if (!out.some((o) => o.shop_product_id === f.shop_product_id)) out.push({ shop_product_id: f.shop_product_id, label: f.label });
  }
  return out;
}

function optionsFrom(candidates: readonly CandidateLine[]): Choice[] {
  const seen = new Set<string>();
  const out: Choice[] = [];
  for (const c of candidates) {
    if (seen.has(c.shop_product_id)) continue;
    seen.add(c.shop_product_id);
    out.push({ shop_product_id: c.shop_product_id, label: c.label });
    if (out.length === MAX_OPTIONS) break;
  }
  return out;
}

interface ClarifyArgs {
  hintIds?: readonly string[];
  phrase?: string;
  /** Segment the question is about, when known. */
  index?: number;
  /** A product to offer first (e.g. the one whose quantity was rejected). */
  first?: Choice;
  kind?: ClarifyKind;
  /** What the chip does when tapped (default add_items). */
  then?: 'add_items' | 'set_qty' | 'query_stock' | 'receive_stock' | 'set_price' | 'remove_item';
  /** Quantity heard, applied to the chosen option. */
  qty?: number;
  /** Rate heard (then 'set_price'). */
  price?: number;
  /** Expiry heard (then 'receive_stock'). */
  expiry?: string | null;
  /** Options to use instead of the segment's candidates. */
  options?: Choice[];
  /** Do not pad with common items. */
  noPad?: boolean;
  /** Words for the {item} / {n} / {qty} of the question. */
  vars?: Readonly<Record<string, string | number>>;
  /** The bill the chip acts on. */
  billNo?: number;
}

/** Clarification with a fixed localised question; options = best candidates of the segment, padded. */
function clarification(pool: Pool, a: ClarifyArgs = {}): PositionedIntent {
  const hintIds = a.hintIds ?? [];
  let list = a.index !== undefined ? pool.lists.find((l) => l.index === a.index) : undefined;
  list ??= pool.lists.find((l) => hintIds.some((id) => l.candidates.some((c) => c.shop_product_id === id)));
  list ??= a.phrase ? pool.lists.find((l) => l.raw === a.phrase) : undefined;
  list ??= pool.lists.find((l) => l.candidates.length > 0) ?? pool.lists[0];
  const own: Choice[] = a.first ? [a.first] : [];
  for (const o of a.options ?? (list ? optionsFrom(list.candidates) : [])) if (!own.some((x) => x.shop_product_id === o.shop_product_id)) own.push(o);
  const options = a.noPad ? own.slice(0, MAX_OPTIONS) : padOptions(own, pool.fallback);
  const spoken = a.phrase ?? list?.raw ?? '';
  return {
    position: list?.index ?? Number.MAX_SAFE_INTEGER,
    intent: {
      type: 'ask_clarification',
      question: clarifyText(pool.language, a.kind ?? (own.length ? 'which' : 'repeat'), a.vars),
      options,
      spoken_phrase: spoken,
      then: a.then ?? 'add_items',
      ...(a.qty !== undefined && a.qty > 0 ? { qty: a.qty } : {}),
      ...(a.price !== undefined && PriceSchema.safeParse(a.price).success ? { price_paise: a.price } : {}),
      ...(a.expiry ? { expiry: a.expiry } : {}),
      ...(validBillNo(a.billNo) ? { bill_no: a.billNo } : {}),
    },
  };
}

function positionOf(pool: Pool, ids: readonly string[]): number {
  let best = Number.MAX_SAFE_INTEGER;
  for (const id of ids) for (const i of pool.segmentsOf.get(id) ?? []) best = Math.min(best, i);
  return best;
}

/**
 * Position of an add_items call. Each item takes the first segment offering its product that no
 * earlier call has taken, so "Bill 1, Maggi, Bill 2, Maggi" puts the second Maggi after "Bill 2"
 * instead of next to the first one (which would send it to the wrong bill).
 */
function claimPosition(pool: Pool, ids: readonly string[]): number {
  let best = Number.MAX_SAFE_INTEGER;
  for (const id of ids) {
    const all = pool.segmentsOf.get(id) ?? [];
    const free = all.find((i) => !pool.claimed.has(i));
    const at = free ?? all[0];
    if (at === undefined) continue;
    pool.claimed.add(at);
    best = Math.min(best, at);
  }
  return best;
}

/** Choice chips for an uncertain item: the other candidates of the segment that offered it. */
function alternativesFor(pool: Pool, id: string): Choice[] {
  const list = pool.lists.find((l) => l.candidates.some((c) => c.shop_product_id === id));
  if (!list) return [];
  return optionsFrom(list.candidates.filter((c) => c.shop_product_id !== id)).slice(0, MAX_ALTERNATIVES);
}

const validBillNo = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 5;

/** The weak segment a digest pick belongs to: the one whose words it quotes, else the next free one. */
function claimWeak(pool: Pool, spoken: string): SegList | undefined {
  if (pool.weakFree.length === 0) return undefined;
  const said = spoken.trim().toLowerCase();
  let at = said ? pool.weakFree.findIndex((l) => l.raw.toLowerCase().includes(said) || said.includes(l.raw.toLowerCase())) : -1;
  if (at < 0) at = 0;
  return pool.weakFree.splice(at, 1)[0];
}

function fixAddItems(args: Record<string, unknown>, pool: Pool, mode: VoiceMode, notes: string[]): PositionedIntent[] | null {
  const rawItems = Array.isArray(args.items) ? args.items : [];
  const items = [];
  const rejectedIds: string[] = [];
  let rejected = false;
  /** An item dropped here because its question is already asked. */
  let settled = false;
  let rejectedPhrase: string | undefined;
  /** Items whose product is fine but whose quantity cannot be real: one question each. */
  const quantityQuestions: PositionedIntent[] = [];
  /** Digest picks: id -> the weak segment they were accepted for. */
  const digestPicks = new Map<string, SegList>();
  for (const raw of rawItems) {
    const parsed = IntentItemSchema.safeParse(raw);
    const id = isRecord(raw) && typeof raw.shop_product_id === 'string' ? raw.shop_product_id : '';
    if (!parsed.success) {
      notes.push(`add_items: dropped item (${parsed.error.issues[0]?.message ?? 'invalid'})`);
      rejected = true;
      rejectedPhrase ??= isRecord(raw) && typeof raw.spoken === 'string' ? raw.spoken : undefined;
      if (id && pool.labels.has(id)) rejectedIds.push(id);
      continue;
    }
    const it = parsed.data;
    const offeredBy = pool.segmentsOf.get(it.shop_product_id) ?? [];
    const fromSuspect = offeredBy.length > 0 && offeredBy.every((i) => pool.lists.find((l) => l.index === i)?.suspect);
    const asked = packQuestion(pool, it, offeredBy);
    if (asked !== null) {
      notes.push(`add_items: ${it.qty} ${it.unit} of ${it.shop_product_id} does not fit its packs, asked`);
      if (asked !== 'elsewhere') quantityQuestions.push(asked);
      settled = true;
    } else if (qtyTooLarge(it.qty, it.unit) || (pool.labels.has(it.shop_product_id) && fromSuspect)) {
      notes.push(`add_items: quantity ${it.qty} ${it.unit} for ${it.shop_product_id} is not a plausible quantity`);
      const label = pool.labels.get(it.shop_product_id) ?? pool.digest?.get(it.shop_product_id);
      quantityQuestions.push(
        clarification(pool, {
          kind: 'quantity',
          index: offeredBy[0],
          hintIds: [it.shop_product_id],
          phrase: offeredBy.length ? undefined : it.spoken,
          first: label ? { shop_product_id: it.shop_product_id, label } : undefined,
        }),
      );
    } else if (pool.labels.has(it.shop_product_id)) {
      items.push(billNumberQty(pool, it, notes));
    } else {
      const weak = pool.digest?.has(it.shop_product_id) ? claimWeak(pool, it.spoken) : undefined;
      if (weak) {
        notes.push(`add_items: digest pick ${it.shop_product_id} for "${weak.raw}", confidence capped`);
        digestPicks.set(it.shop_product_id, weak);
        items.push({ ...it, confidence: Math.min(it.confidence, DIGEST_CONFIDENCE_CAP) });
      } else {
        notes.push(`add_items: unknown product id ${it.shop_product_id}`);
        rejected = true;
        rejectedPhrase ??= it.spoken;
      }
    }
  }
  if (items.length === 0) return (quantityQuestions.length || settled) && !rejected ? quantityQuestions : null;

  const billNo = mode === 'owner' ? args.bill_no : undefined;
  if (billNo !== undefined && billNo !== null && !validBillNo(billNo)) {
    notes.push(`add_items: bill_no ${String(billNo)} out of range`);
    return null;
  }
  const alternatives: Record<string, Choice[]> = {};
  for (const it of items) {
    const weak = digestPicks.get(it.shop_product_id);
    if (weak) {
      // A digest pick is a guess by sound: always give the owner other chips to tap.
      const alts = padOptions(optionsFrom(weak.candidates), pool.fallback)
        .filter((c) => c.shop_product_id !== it.shop_product_id)
        .slice(0, MAX_ALTERNATIVES);
      if (alts.length) alternatives[it.shop_product_id] = alts;
    } else if (it.confidence < LOW_CONFIDENCE) {
      const alts = alternativesFor(pool, it.shop_product_id);
      if (alts.length) alternatives[it.shop_product_id] = alts;
    }
  }
  const intent: Intent = {
    type: 'add_items',
    ...(typeof billNo === 'number' ? { bill_no: billNo } : {}),
    items,
    ...(Object.keys(alternatives).length ? { alternatives } : {}),
  };
  const position = Math.min(
    claimPosition(pool, items.map((i) => i.shop_product_id)),
    ...[...digestPicks.values()].map((w) => w.index),
  );
  const out: PositionedIntent[] = [{ intent, position }, ...quantityQuestions];
  // Items we had to drop still deserve a question, so the speaker is not silently ignored.
  if (rejected) out.push(clarification(pool, { hintIds: rejectedIds, phrase: rejectedPhrase }));
  return out;
}

/**
 * Reliability fix 1 (production: "Bill two-la … Britannia fifty fifty one" came back as 2 packs): a
 * number consumed as a bill reference ("bill N") is not available as a quantity. When the model's
 * quantity equals such a bill number and the words of the item's segment said otherwise (another
 * number, or none at all), the words win: the segment's own line quantity.
 */
function billNumberQty<T extends { shop_product_id: string; qty: number }>(pool: Pool, it: T, notes: string[]): T {
  if (pool.billNumbers.size === 0 || !pool.billNumbers.has(it.qty)) return it;
  const lists = pool.lists.filter((l) => !l.role && l.candidates.some((c) => c.shop_product_id === it.shop_product_id));
  const line = lists[0]?.candidates.find((c) => c.shop_product_id === it.shop_product_id);
  if (!line || lists.some((l) => l.explicitQty && l.spokenQty === it.qty) || line.qty === it.qty) return it;
  notes.push(`add_items: quantity ${it.qty} for ${it.shop_product_id} is the bill number said, not a quantity; ${line.qty} from the words`);
  return { ...it, qty: line.qty };
}

/** The question of an amount that does not fit the packs (pack-doubt.ts). */
function packClarification(pool: Pool, index: number | undefined, d: PackDoubt, then: 'add_items' | 'set_qty' = 'add_items'): PositionedIntent {
  const c = clarification(pool, { index, kind: d.kind, options: d.options, vars: d.vars, noPad: true, then, qty: d.qty });
  return index === undefined ? c : { ...c, position: index };
}

/**
 * "half Maggi" / "250 ml oil" when the model picked the item: the question instead of a line. Null = the
 * amount fits; 'elsewhere' = the segment's own question is asked anyway (validateCalls).
 */
function packQuestion(pool: Pool, it: { shop_product_id: string; qty: number; spoken: string }, offeredBy: readonly number[]): PositionedIntent | 'elsewhere' | null {
  const lists = pool.lists.filter((l) => offeredBy.includes(l.index));
  const near = lists.filter((l) => l.candidates.some((c) => c.shop_product_id === it.shop_product_id && c.score >= (l.candidates[0]?.score ?? 0) - 0.2));
  const from = near.length ? near : lists;
  if (from.length && from.every((l) => l.packDoubt)) return 'elsewhere';
  const doubts = from.map((l) => l.candidates.find((c) => c.shop_product_id === it.shop_product_id)?.pack_doubt);
  if (doubts.length && doubts.every(Boolean)) return packClarification(pool, from[0]?.index, doubts[0] as PackDoubt);
  if (Number.isInteger(it.qty) || !pool.isPacked(it.shop_product_id)) return null;
  const label = pool.labels.get(it.shop_product_id) ?? pool.digest?.get(it.shop_product_id);
  return label ? packClarification(pool, from[0]?.index, { kind: 'packets', options: [{ shop_product_id: it.shop_product_id, label }], vars: { item: label, size: '' } }) : null;
}

/** Turns one proposed call into a validated intent, or null (caller downgrades to a clarification). */
function validateCall(call: ProposedCall, input: ValidateInput, pool: Pool, notes: string[]): PositionedIntent[] | null {
  const { mode } = input;
  if (!call.parsed || !isRecord(call.args)) {
    notes.push(`${call.name}: unparseable arguments`);
    return null;
  }
  const type = call.name as IntentType;
  if (!(intentTypesFor(mode) as readonly IntentType[]).includes(type)) {
    notes.push(`${call.name}: not allowed in ${mode} mode`);
    return null;
  }
  const args = call.args;

  if (type === 'add_items') return fixAddItems(args, pool, mode, notes);

  if (type === 'query_stock') {
    const ids = (Array.isArray(args.shop_product_ids) ? args.shop_product_ids : []).filter(
      (x): x is string => typeof x === 'string' && pool.labels.has(x),
    );
    const unique = [...new Set(ids)].slice(0, 5);
    if (unique.length === 0) {
      notes.push('query_stock: no known ids');
      return null;
    }
    // Owner: the exact count is answered for these ids; `shop_product_id` names the primary one.
    const intent: Intent = { type, shop_product_ids: unique, ...(mode === 'owner' ? { shop_product_id: unique[0] as string } : {}) };
    return [{ intent, position: positionOf(pool, unique) }];
  }

  if (type === 'receive_stock') {
    // Only products the matcher offered (or lines already on a bill): a stock write is never a digest guess.
    const items: ReceiveStockItem[] = [];
    const doubtful: string[] = [];
    for (const raw of Array.isArray(args.items) ? args.items : []) {
      const parsed = ReceiveStockItemSchema.safeParse(raw);
      const id = isRecord(raw) && typeof raw.shop_product_id === 'string' ? raw.shop_product_id : '';
      if (parsed.success && pool.labels.has(parsed.data.shop_product_id) && !qtyTooLarge(parsed.data.qty, null, MAX_RECEIVE_QTY)) {
        const { gtin: _modelGtin, ...item } = parsed.data; // a barcode never comes from the model
        items.push(item);
      }
      else {
        notes.push(`receive_stock: dropped item ${id || '(no id)'}`);
        if (id && pool.labels.has(id)) doubtful.push(id);
      }
    }
    const out: PositionedIntent[] = [];
    if (items.length) out.push({ intent: { type, items: mergeReceived(items) }, position: positionOf(pool, items.map((i) => i.shop_product_id)) });
    if (doubtful.length || items.length === 0) out.push(clarification(pool, { hintIds: doubtful, then: 'receive_stock', kind: doubtful.length ? 'quantity' : undefined }));
    return out;
  }

  if (type === 'set_price') {
    // Only a product the matcher offered, a sane rate, and never a digest guess.
    const id = typeof args.shop_product_id === 'string' ? args.shop_product_id : '';
    const price = PriceSchema.safeParse(args.price_paise);
    if (!id || !pool.labels.has(id) || !price.success) {
      notes.push(`set_price: rejected (${!price.success ? 'price' : 'id'})`);
      return null;
    }
    return [{ intent: { type, shop_product_id: id, price_paise: price.data }, position: positionOf(pool, [id]) }];
  }

  if (type === 'add_product') {
    // gtin only ever comes from the camera's barcode (pipeline.ts), never from the model.
    const parsed = AddProductIntent.safeParse({ ...args, type, needs_confirm: true, source: 'voice', alternatives: undefined, gtin: undefined });
    if (parsed.success && !parsed.data.name.trim()) {
      notes.push('add_product: no name');
      return null;
    }
    if (!parsed.success) {
      notes.push(`add_product: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
      return null;
    }
    return [{ intent: parsed.data, position: Number.MAX_SAFE_INTEGER }];
  }

  if (type === 'ask_clarification') {
    let options: Choice[] = (Array.isArray(args.options) ? args.options : [])
      .filter((o): o is Record<string, unknown> => isRecord(o) && typeof o.shop_product_id === 'string' && pool.labels.has(o.shop_product_id))
      .map((o) => ({
        shop_product_id: o.shop_product_id as string,
        // Labels come from the catalogue, not from the LLM.
        label: pool.labels.get(o.shop_product_id as string) as string,
      }))
      .slice(0, MAX_OPTIONS);
    const spoken = typeof args.spoken_phrase === 'string' ? args.spoken_phrase : '';
    if (options.length === 0) {
      // The LLM offered nothing usable: use the candidates of the segment it is asking about.
      const said = spoken.trim().toLowerCase();
      const list = (said ? pool.lists.find((l) => l.raw.toLowerCase().includes(said)) : undefined) ?? pool.lists.find((l) => l.weak) ?? undefined;
      if (list) options = optionsFrom(list.candidates);
    }
    const kind: ClarifyKind = options.length ? 'which' : 'repeat';
    options = padOptions(options, pool.fallback);
    const candidate = {
      type,
      // Never the LLM's own words: a fixed, localised question (round 3 audit §4.4).
      question: clarifyText(pool.language, kind),
      options,
      spoken_phrase: spoken,
      then:
        args.then === 'set_qty'
          ? 'set_qty'
          : mode === 'owner' && (args.then === 'query_stock' || args.then === 'receive_stock')
            ? args.then
            : 'add_items',
      // A bill number said as "bill N" is never the chip's quantity (unless the item's words said it too).
      ...(typeof args.qty === 'number' && args.qty > 0 && !qtyTooLarge(args.qty, null) && !(pool.billNumbers.has(args.qty) && !pool.lists.some((l) => l.explicitQty && l.spokenQty === args.qty))
        ? { qty: args.qty }
        : {}),
      ...(mode === 'owner' && validBillNo(args.bill_no) ? { bill_no: args.bill_no } : {}),
    };
    const parsed = IntentSchema.safeParse(candidate);
    if (!parsed.success) return null;
    return [{ intent: parsed.data, position: positionOf(pool, options.map((o) => o.shop_product_id)) }];
  }

  // remove_item / set_qty / close_bill / cancel_bill / switch_bill / mark_order_ready / place_order
  const parsed = IntentSchema.safeParse({ type, ...args });
  if (!parsed.success) {
    notes.push(`${type}: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
    return null;
  }
  const intent = parsed.data;
  if (intent.type === 'cancel_bill' && !namesBillToCancel(input)) {
    // Live bug: "last item cancel" came back as cancel_bill and took 6 lines with it. Only words that
    // name the bill cancel it (segment.ts reads those itself); anything else is asked.
    notes.push('cancel_bill: the bill was not named, dropped');
    const asked = input.segments.some((s) => (s.type === 'item' ? s.role === 'remove' : s.command.kind === 'remove_last' || s.command.kind === 'remove_unclear'));
    return asked ? [] : [clarification(pool, { kind: 'remove_what', options: [], noPad: true, then: 'remove_item', phrase: input.transcript })];
  }
  if (mode === 'customer' && 'bill_no' in intent) delete (intent as { bill_no?: number }).bill_no;
  if (intent.type === 'remove_item' && intent.target !== 'last' && !pool.labels.has(intent.target)) {
    notes.push(`remove_item: unknown id ${intent.target}`);
    return null;
  }
  if (intent.type === 'set_qty' && !pool.labels.has(intent.shop_product_id)) {
    notes.push(`set_qty: unknown id ${intent.shop_product_id}`);
    return null;
  }
  if (intent.type === 'set_qty' && !Number.isInteger(intent.qty) && pool.isPacked(intent.shop_product_id)) {
    notes.push(`set_qty: ${intent.qty} of a packed item, asked`);
    const label = pool.labels.get(intent.shop_product_id) as string;
    return [packClarification(pool, undefined, { kind: 'packets', options: [{ shop_product_id: intent.shop_product_id, label }], vars: { item: label, size: '' } }, 'set_qty')];
  }
  if (intent.type === 'set_qty' && qtyTooLarge(intent.qty, null)) {
    notes.push(`set_qty: quantity ${intent.qty} is not a plausible quantity`);
    const label = pool.labels.get(intent.shop_product_id) as string;
    return [clarification(pool, { kind: 'quantity', hintIds: [intent.shop_product_id], first: { shop_product_id: intent.shop_product_id, label } })];
  }
  const ids = intent.type === 'remove_item' && intent.target !== 'last' ? [intent.target] : intent.type === 'set_qty' ? [intent.shop_product_id] : [];
  return [{ intent, position: ids.length ? positionOf(pool, ids) : Number.MAX_SAFE_INTEGER }];
}

/** Do the words name the bill itself ("bill", not "bill-la …") and no item? */
function namesBillToCancel(input: ValidateInput): boolean {
  const text = (input.transcript ?? input.segments.map((s) => s.raw).join(' ')).toLowerCase();
  if (!/\b(bill|bil|bills|beel)\b(?![\s-]*(?:\d[\s-]*)?(?:la|le|il|ile|lendhu|lerndhu|irundhu|irunthu|mein|me|se)\b)/.test(text)) return false;
  if (/\b(last|kadaisi|kadasi|pichla|pichhla|aakhri|akhri|item)\b/.test(text)) return false;
  return !input.segments.some((s) => s.type === 'item' && (s.candidates[0]?.score ?? 0) >= WEAK_SCORE);
}

/**
 * "Take it off" at the counter, settled without the model: the last line, the line the words name, or
 * a question. Only a line that is on the bill (or was added earlier in the same sentence) is removed.
 */
function removeIntents(input: ValidateInput, pool: Pool, notes: string[]): PositionedIntent[] {
  const ctx = input.context;
  const out: PositionedIntent[] = [];
  let active = ctx.active_bill ?? (ctx.open_bills.length === 1 ? ctx.open_bills[0] : undefined) ?? 1;
  const bills = new Map<number, { shop_product_id: string; name: string; qty: number }[]>();
  for (const b of ctx.bill_lines ?? []) bills.set(b.bill_no, [...b.lines]);
  const linesOf = (n: number): { shop_product_id: string; name: string; qty: number }[] => {
    const cur = bills.get(n) ?? [];
    bills.set(n, cur);
    return cur;
  };
  const ask = (index: number, raw: string, n: number, a: Omit<ClarifyArgs, 'index' | 'phrase'>): void => {
    const c = clarification(pool, { options: [], ...a, noPad: true, then: 'remove_item', phrase: raw, billNo: n });
    out.push({ ...c, position: index });
  };
  for (const s of input.segments) {
    if (s.type === 'command') {
      const c = s.command;
      if (c.kind === 'switch_bill') active = c.bill_no;
      else if (c.kind === 'remove_unclear') ask(s.index, s.raw, active, { kind: 'remove_what' });
      else if (c.kind === 'remove_last') {
        const n = c.bill_no ?? active;
        const lines = linesOf(n);
        if (lines.length === 0) ask(s.index, s.raw, n, { kind: 'remove_empty', vars: { n } });
        else {
          lines.pop();
          out.push({ position: s.index, intent: { type: 'remove_item', ...(c.bill_no ? { bill_no: c.bill_no } : {}), target: 'last' } });
        }
      }
      continue;
    }
    const best = s.candidates[0];
    if (s.role !== 'remove') {
      // Added earlier in this sentence: it can be taken off again.
      if (!s.role && best && !linesOf(active).some((l) => l.shop_product_id === best.shop_product_id)) linesOf(active).push({ shop_product_id: best.shop_product_id, name: best.label, qty: best.qty });
      continue;
    }
    const n = s.remove_bill ?? active;
    const lines = linesOf(n);
    const spoken = s.product_phrase || s.raw;
    if (lines.length === 0) {
      ask(s.index, s.raw, n, { kind: 'remove_empty', vars: { n } });
      continue;
    }
    const chip = (l: { shop_product_id: string; name: string }): Choice => ({ shop_product_id: l.shop_product_id, label: pool.labels.get(l.shop_product_id) ?? l.name });
    const isSure = (id: string): boolean => (s.on_bill?.sure.includes(id) ?? false) || (best?.shop_product_id === id && best.score >= LOW_CONFIDENCE);
    const sure = lines.filter((l) => isSure(l.shop_product_id));
    const maybe = sure.length ? [] : lines.filter((l) => s.on_bill?.maybe.includes(l.shop_product_id));
    if (sure.length !== 1) {
      const options = (sure.length ? sure : maybe).map(chip);
      notes.push(`remove "${s.raw}": ${sure.length || maybe.length} lines could be meant`);
      if (options.length) ask(s.index, s.raw, n, { kind: 'remove_which', options });
      else ask(s.index, s.raw, n, { kind: 'remove_absent', vars: { item: best && best.score >= LOW_CONFIDENCE && best.locked ? best.label : spoken, n } });
      continue;
    }
    const line = sure[0] as { shop_product_id: string; name: string; qty: number };
    // "rendu Maggi cancel" with five on the bill: the whole line, or two of them? Ask.
    const heard = s.quantity.explicit ? (s.candidates.find((c) => c.shop_product_id === line.shop_product_id)?.qty ?? s.quantity.value) : null;
    if (heard !== null && !(s.quantity.unit !== null && MEASURE.has(s.quantity.unit) && best?.unit === 'pcs') && heard !== line.qty) {
      ask(s.index, s.raw, n, { kind: 'remove_qty', options: [chip(line)], vars: { item: chip(line).label, n, qty: line.qty } });
      continue;
    }
    lines.splice(lines.indexOf(line), 1);
    out.push({ position: s.index, intent: { type: 'remove_item', ...(s.remove_bill ? { bill_no: s.remove_bill } : {}), target: line.shop_product_id } });
  }
  return out;
}

/** Bill commands that segment.ts recognised deterministically, as intents in spoken order (owner only). */
export function commandIntents(segments: readonly SegmentInfo[], ctx: VoiceContext): PositionedIntent[] {
  const out: PositionedIntent[] = [];
  for (const s of segments) {
    if (s.type !== 'command') continue;
    const c = s.command;
    switch (c.kind) {
      case 'switch_bill':
        out.push({ position: s.index, intent: { type: 'switch_bill', bill_no: c.bill_no } });
        break;
      case 'close_bill':
        out.push({ position: s.index, intent: { type: 'close_bill', ...(c.bill_no ? { bill_no: c.bill_no } : {}) } });
        break;
      case 'cancel_bill': {
        // cancel_bill needs an explicit bill: fall back to the active (or only open) bill.
        const no = c.bill_no ?? ctx.active_bill ?? (ctx.open_bills.length === 1 ? ctx.open_bills[0] : undefined);
        if (no) out.push({ position: s.index, intent: { type: 'cancel_bill', bill_no: no } });
        break;
      }
      case 'order_ready':
        out.push({ position: s.index, intent: { type: 'mark_order_ready', order_code: c.order_code } });
        break;
      case 'order_pickup':
        out.push({ position: s.index, intent: { type: 'pickup_order', order_code: c.order_code } });
        break;
      case 'mark_paid':
        out.push({ position: s.index, intent: { type: 'mark_paid', mode: c.mode, ...(c.inferred ? { mode_inferred: true } : {}) } });
        break;
      case 'briefing':
        out.push({ position: s.index, intent: { type: 'briefing', action: c.action } });
        break;
      case 'navigate':
        out.push({ position: s.index, intent: { type: 'navigate', screen: c.screen } });
        break;
      case 'query_expiring':
        out.push({ position: s.index, intent: { type: 'query_expiring' } });
        break;
      case 'bill_total':
        out.push({ position: s.index, intent: { type: 'bill_total', ...(c.bill_no ? { bill_no: c.bill_no } : {}) } });
        break;
    }
  }
  return out;
}

/** One line per product: "10 Surf, 5 Surf" becomes 15. */
function mergeReceived(items: readonly ReceiveStockItem[]): ReceiveStockItem[] {
  const out: ReceiveStockItem[] = [];
  for (const it of items) {
    const cur = out.find((o) => o.shop_product_id === it.shop_product_id && (o.expiry ?? null) === (it.expiry ?? null));
    if (cur) cur.qty += it.qty;
    else out.push({ ...it });
  }
  return out;
}

/**
 * Item segments with a role (owner mode), resolved without the LLM.
 *  - stock_query:   a usable match (score >= 0.5) -> query_stock for it, plus the other packs that tie
 *                   with it when nothing locked one ("Surf" = 500 g and 1 kg, each with its count).
 *  - receive_stock: a locked match >= 0.75 with a spoken, plausible quantity -> one receive_stock for the
 *                   whole run. Stock is only written for a certain product AND a certain number.
 *                   Round 4: each item carries the expiry heard with it.
 *  - set_price:     a locked match -> set_price; several packs tie ("Surf") -> the one pack whose current
 *                   rate is within 2x of the new one, with needs_confirm; no product words ("onnu 50 rs")
 *                   -> the single item received / added earlier in this utterance, else context.last_action.
 *  - add_product:   the name matches an existing item (locked >= 0.85) -> receive_stock / set_price for it;
 *                   otherwise add_product (needs_confirm) with up to 3 near matches as alternatives.
 * Anything less becomes a clarification whose `then` is the role, so the chip finishes the same action.
 */
export function roleIntents(pool: Pool, notes: string[]): PositionedIntent[] {
  const out: PositionedIntent[] = [];
  let run: { items: ReceiveStockItem[]; position: number } | null = null;
  /** The single item a following "onnu 50 rs" refers to, within this utterance. */
  let lastSingle: { id: string } | { addProduct: Extract<Intent, { type: 'add_product' }> } | null = null;
  const flush = (): void => {
    if (run) out.push({ position: run.position, intent: { type: 'receive_stock', items: mergeReceived(run.items) } });
    run = null;
  };
  for (const l of pool.lists) {
    if (l.role !== 'receive_stock') flush();
    if (!l.role || l.role === 'remove') continue;
    const best = l.candidates[0];
    const usable = best !== undefined && best.score >= WEAK_SCORE;
    if (l.role === 'stock_query') {
      if (!best || !usable) {
        notes.push(`stock query "${l.raw}": no usable match`);
        out.push(clarification(pool, { index: l.index, then: 'query_stock' }));
        continue;
      }
      const ids = best.locked
        ? [best.shop_product_id]
        : l.candidates.filter((c) => c.score >= best.score - QUERY_TIE_WINDOW).slice(0, MAX_OPTIONS).map((c) => c.shop_product_id);
      out.push({ position: l.index, intent: { type: 'query_stock', shop_product_ids: ids, shop_product_id: ids[0] as string } });
      continue;
    }
    if (l.role === 'set_price') {
      out.push(...priceIntents(pool, l, lastSingle, notes));
      continue;
    }
    if (l.role === 'add_product') {
      const r = newProductIntents(pool, l, notes);
      out.push(...r.intents);
      lastSingle = r.single;
      continue;
    }
    // receive_stock
    const expiry = l.expiry ?? undefined;
    // Reliability fix 4: a pack size ("two hundred gram", "200 g", "ara kilo", "one litre") selects the
    // pack of a packed item; it is never the number of packs that came in.
    const packOnly = best !== undefined && best.unit === 'pcs' && l.spokenUnit !== null && MEASURE.has(l.spokenUnit);
    if (packOnly && l.explicitQty) notes.push(`stock receipt "${l.raw}": ${l.spokenQty} ${l.spokenUnit} is the pack size, not a quantity`);
    const heard = best && l.explicitQty && !l.suspect && !l.doubt && !packOnly ? best.qty : undefined;
    if (pool.scan) {
      const scanOut = scanReceipt(pool, l, heard, notes);
      if (scanOut) {
        out.push(scanOut);
        lastSingle = null;
        continue;
      }
    }
    if (l.deictic) {
      // "idha / this" with no photo to read: ask for the name; the chip finishes the receipt.
      notes.push(`stock receipt "${l.raw}": product named only by "this"`);
      out.push(clarification(pool, { index: l.index, then: 'receive_stock', qty: deicticQty(l), kind: 'name', expiry }));
      lastSingle = null;
      continue;
    }
    if (!best || !usable || !best.locked || best.score < LOW_CONFIDENCE) {
      notes.push(`stock receipt "${l.raw}": product not certain`);
      out.push(clarification(pool, { index: l.index, then: 'receive_stock', qty: heard, kind: l.suspect ? 'quantity' : undefined, expiry }));
      lastSingle = null;
    } else if (heard === undefined) {
      notes.push(`stock receipt "${l.raw}": no plausible quantity heard`);
      // "How many came in?" about that one item (the chip opens the quantity chips), never padded.
      // A number heard that cannot be a quantity ("4821") keeps "say the quantity again".
      out.push(clarification(pool, { index: l.index, then: 'receive_stock', kind: l.suspect ? 'quantity' : 'scan_qty', noPad: !l.suspect, ...(l.suspect ? {} : { options: [] }), first: { shop_product_id: best.shop_product_id, label: best.label }, expiry }));
      lastSingle = null;
    } else {
      run ??= { items: [], position: l.index };
      run.items.push({ shop_product_id: best.shop_product_id, qty: heard, ...(expiry ? { expiry } : {}) });
      lastSingle = run.items.length === 1 ? { id: best.shop_product_id } : null;
    }
  }
  flush();
  return pool.scan ? out : guardRemainder(pool, out, notes);
}

/**
 * Reliability fix 4 (production S2: "…, update pannikko" became an unknown-item question next to a
 * receipt written with the wrong number): when a receipt utterance also has a remainder of words
 * that name nothing (no number, no usable match), no receipt of that utterance is written. Each
 * becomes "How many came in?" for its item, carrying the number understood (one tap writes it), and
 * the remainder's own question is dropped.
 */
function guardRemainder(pool: Pool, out: PositionedIntent[], notes: string[]): PositionedIntent[] {
  const junk = pool.lists.filter(
    (l) => l.role === 'receive_stock' && !l.deictic && l.productPhrase.trim() !== '' && !l.explicitQty && !l.candidates.some((c) => c.score >= WEAK_SCORE),
  );
  if (junk.length === 0 || !out.some((p) => p.intent.type === 'receive_stock')) return out;
  const junkAt = new Set(junk.map((l) => l.index));
  notes.push(`stock receipt: unparsed remainder ${junk.map((l) => `"${l.raw}"`).join(', ')}, nothing written`);
  return out.flatMap((p): PositionedIntent[] => {
    if (p.intent.type === 'ask_clarification' && junkAt.has(p.position)) return [];
    if (p.intent.type !== 'receive_stock') return [p];
    return p.intent.items.map((it) => {
      const label = pool.labels.get(it.shop_product_id) ?? it.shop_product_id;
      return clarification(pool, { index: p.position, then: 'receive_stock', kind: 'scan_qty', noPad: true, options: [], first: { shop_product_id: it.shop_product_id, label }, qty: it.qty, expiry: it.expiry ?? null });
    });
  });
}

/**
 * Scan-fix: the questions a receipt gets in the scan sheet instead of the counter's generic ones.
 * Null = the ordinary rules apply (a certain item with a plausible quantity is written).
 *  - barcode and words disagree             -> "which one?" with both, nothing written
 *  - a certain item, no (trustworthy) number -> "How many came in?" with only that item (the app shows
 *                                              its +1 / +5 / … chips)
 *  - a certain item, more than MAX_ITEM_QTY  -> "big number, tap to confirm": the chip carries the qty
 *  - a doubtful number on an uncertain item  -> "which one?" without the number (+ a "50-50" chip)
 */
function scanReceipt(pool: Pool, l: SegList, heard: number | undefined, notes: string[]): PositionedIntent | null {
  const best = l.candidates[0];
  const expiry = l.expiry ?? undefined;
  if (l.conflict) {
    notes.push(`scan "${l.raw}": barcode names ${l.conflict.label}, words name something else`);
    const options = [{ shop_product_id: l.conflict.shop_product_id, label: l.conflict.label }, ...optionsFrom(l.candidates)];
    return clarification(pool, { index: l.index, then: 'receive_stock', kind: 'scan_which', options, noPad: true, qty: heard, expiry });
  }
  if (l.deictic) return null;
  const certain = best !== undefined && best.locked === true && best.score >= LOW_CONFIDENCE;
  if (certain && heard === undefined && !l.suspect) {
    notes.push(`scan "${l.raw}": no ${l.doubt ? 'trustworthy ' : ''}quantity heard`);
    return clarification(pool, {
      index: l.index, then: 'receive_stock', kind: 'scan_qty', noPad: true, expiry,
      first: { shop_product_id: best.shop_product_id, label: best.label }, options: l.doubtOptions,
    });
  }
  if (certain && heard !== undefined && qtyTooLarge(heard, null, MAX_ITEM_QTY)) {
    notes.push(`scan "${l.raw}": quantity ${heard} needs a confirm`);
    return clarification(pool, { index: l.index, then: 'receive_stock', kind: 'scan_big', noPad: true, qty: heard, expiry, first: { shop_product_id: best.shop_product_id, label: best.label }, options: [] });
  }
  if (!certain && l.doubt) {
    notes.push(`scan "${l.raw}": product not certain, quantity doubtful`);
    const options = [...optionsFrom(l.candidates), ...l.doubtOptions];
    return clarification(pool, { index: l.index, then: 'receive_stock', expiry, options, ...(l.generic && !l.nameNumber ? {} : { kind: 'scan_which_new' as const, noPad: options.length > 0 }) });
  }
  if (!certain && !l.generic) {
    // A product attempt the shop may not have ("Britannia kutte", "milk pickies"): the best chips,
    // and the question says how to add it as a new item instead.
    notes.push(`scan "${l.raw}": product not certain`);
    const own = optionsFrom(l.candidates);
    return clarification(pool, { index: l.index, then: 'receive_stock', qty: heard, kind: 'scan_which_new', expiry, ...(own.length ? { noPad: true } : {}) });
  }
  return null;
}

/** The quantity of a deictic receipt ("pathu vandhu iruku" = 10); undefined when none was spoken. */
function deicticQty(l: SegList): number | undefined {
  return l.explicitQty && !l.suspect ? l.spokenQty : undefined;
}

function priceIntents(
  pool: Pool,
  l: SegList,
  lastSingle: { id: string } | { addProduct: Extract<Intent, { type: 'add_product' }> } | null,
  notes: string[],
): PositionedIntent[] {
  const price = l.price ?? 0;
  if (!PriceSchema.safeParse(price).success) {
    notes.push(`set_price "${l.raw}": rate ${price} out of range`);
    return [clarification(pool, { index: l.index, then: 'set_price', kind: 'price' })];
  }
  // "onnu 50 rs": no product words -> the last single item.
  if (!l.productPhrase) {
    if (lastSingle && 'addProduct' in lastSingle) {
      lastSingle.addProduct.price_paise = price; // the new item being added in this same breath
      return [];
    }
    if (lastSingle) return [{ position: l.index, intent: { type: 'set_price', shop_product_id: lastSingle.id, price_paise: price, applies_to: 'last_item' } }];
    const last = pool.context.last_action;
    if (!last) return [{ position: l.index, intent: { type: 'set_price', price_paise: price, applies_to: 'last_item' } }];
    if (last.items.length === 1) {
      const id = last.items[0]?.shop_product_id;
      // After a bill line, "rendu 20 rupees" is far more likely a sale than a new rate: ask first.
      const confirm = last.type === 'add_items';
      return [{ position: l.index, intent: { type: 'set_price', ...(id ? { shop_product_id: id } : {}), price_paise: price, applies_to: 'last_item', ...(confirm ? { needs_confirm: true } : {}) } }];
    }
    notes.push(`set_price "${l.raw}": last action had ${last.items.length} items`);
    const options = last.items.flatMap((i) => (i.shop_product_id ? [{ shop_product_id: i.shop_product_id, label: i.name }] : []));
    return [clarification(pool, { index: l.index, then: 'set_price', price, options, kind: 'which' })];
  }
  const best = l.candidates[0];
  if (best && l.otherPack) {
    // "Surf Excel 3 kg rate 300": no such pack. Never the rate of another pack.
    notes.push(`set_price "${l.raw}": no pack of that size`);
    return [clarification(pool, { index: l.index, then: 'set_price', price })];
  }
  if (best && best.locked && best.score >= LOW_CONFIDENCE) {
    const ratio = best.price_paise > 0 ? price / best.price_paise : 1;
    const jump = ratio > PRICE_JUMP_FACTOR || ratio < 1 / PRICE_JUMP_FACTOR;
    return [{ position: l.index, intent: { type: 'set_price', shop_product_id: best.shop_product_id, price_paise: price, ...(jump || l.partRate ? { needs_confirm: true } : {}) } }];
  }
  if (best && best.score >= WEAK_SCORE) {
    const tied = l.candidates.filter((c) => c.score >= best.score - QUERY_TIE_WINDOW);
    const fits = tied.filter((c) => c.price_paise > 0 && price / c.price_paise <= PRICE_PICK_FACTOR && c.price_paise / price <= PRICE_PICK_FACTOR);
    if (fits.length === 1) {
      const pick = fits[0] as CandidateLine;
      notes.push(`set_price "${l.raw}": ${pick.label} picked by price`);
      return [{ position: l.index, intent: { type: 'set_price', shop_product_id: pick.shop_product_id, price_paise: price, needs_confirm: true } }];
    }
  }
  notes.push(`set_price "${l.raw}": product not certain`);
  return [clarification(pool, { index: l.index, then: 'set_price', price })];
}

/** First word(s) of the name that are a known brand ("Tiger biscuit" -> null unless Tiger is stocked). */
export function brandOf(name: string, brands: readonly string[]): string | null {
  const n = name.toLowerCase();
  const hit = [...brands].sort((a, b) => b.length - a.length).find((b) => n === b.toLowerCase() || n.startsWith(`${b.toLowerCase()} `));
  return hit ?? null;
}

function newProductIntents(
  pool: Pool,
  l: SegList,
  notes: string[],
): { intents: PositionedIntent[]; single: { id: string } | { addProduct: Extract<Intent, { type: 'add_product' }> } | null } {
  const d = l.newProduct;
  if (!d || !d.name) {
    notes.push(`add_product "${l.raw}": no name heard`);
    return { intents: [clarification(pool, { index: l.index, kind: 'name', then: 'receive_stock', options: [], noPad: true, qty: d?.qty ?? undefined, expiry: l.expiry })], single: null };
  }
  const best = l.candidates[0];
  const qty = d.qty !== null && !qtyTooLarge(d.qty, null, MAX_RECEIVE_QTY) ? d.qty : undefined;
  // Bug 1: in the scan sheet a NEW item stays a new item whatever alias matches ("britannia" ->
  // Good Day): look-alikes are only offered as alternatives below.
  if (best && best.locked && best.score >= EXISTING_MATCH_SCORE && !pool.scan && !pool.keepNewItems) {
    // Already stocked: this is a receipt (and maybe a new rate), not a new product.
    notes.push(`add_product "${d.name}": matches ${best.label}`);
    const intents: PositionedIntent[] = [];
    if (qty !== undefined) {
      intents.push({ position: l.index, intent: { type: 'receive_stock', items: [{ shop_product_id: best.shop_product_id, qty, ...(l.expiry ? { expiry: l.expiry } : {}) }] } });
    }
    if (d.price_paise !== null && d.price_paise !== best.price_paise && PriceSchema.safeParse(d.price_paise).success) {
      intents.push({ position: l.index, intent: { type: 'set_price', shop_product_id: best.shop_product_id, price_paise: d.price_paise } });
    }
    if (intents.length === 0) intents.push(clarification(pool, { index: l.index, then: 'receive_stock', kind: 'quantity', first: { shop_product_id: best.shop_product_id, label: best.label } }));
    return { intents, single: { id: best.shop_product_id } };
  }
  // Ranked by name (alt-rank.ts): a same-named item first, a bare brand / alias hit last.
  const near = rankAlternatives(
    d.name,
    l.candidates.filter((c) => c.score >= NEAR_MATCH_SCORE).map((c) => ({ shop_product_id: c.shop_product_id, label: c.label, name: c.label, brand: brandOf(c.label, pool.brands), score: c.score })),
    [],
    MAX_NEAR_MATCHES,
  );
  const okPrice = (p: number | null): number | null => (p !== null && PriceSchema.safeParse(p).success ? p : null);
  const candidate = {
    type: 'add_product' as const,
    name: d.name.slice(0, 120),
    brand: d.brand !== undefined ? d.brand : brandOf(d.name, pool.brands),
    ...(d.pack_size !== null ? { pack_size: d.pack_size } : {}),
    ...(d.unit ? { unit: d.unit } : {}),
    is_loose: d.is_loose,
    price_paise: okPrice(d.price_paise),
    mrp_paise: okPrice(d.mrp_paise),
    ...(qty !== undefined ? { qty } : {}),
    expiry: l.expiry ?? null,
    needs_confirm: true as const,
    ...(near.length ? { alternatives: near } : {}),
    source: d.source ?? ('voice' as const),
  };
  const parsed = AddProductIntent.safeParse(candidate);
  if (!parsed.success) {
    notes.push(`add_product "${d.name}": ${parsed.error.issues[0]?.message ?? 'invalid'}`);
    return { intents: [clarification(pool, { index: l.index, kind: 'name', options: [], noPad: true })], single: null };
  }
  const intent = parsed.data;
  return { intents: [{ position: l.index, intent }], single: { addProduct: intent } };
}

export function validateCalls(input: ValidateInput): ValidateResult {
  const notes: string[] = [];
  const pool = buildPool(input);
  const deterministic = input.mode === 'owner' ? commandIntents(input.segments, input.context) : [];
  const handled = new Set<IntentType>(deterministic.map((d) => d.intent.type));
  const out: PositionedIntent[] = input.mode === 'owner' ? [...roleIntents(pool, notes), ...removeIntents(input, pool, notes)] : [];

  for (const call of input.calls) {
    const result = validateCall(call, input, pool, notes);
    if (result) {
      for (const r of result) {
        // The deterministic commands are authoritative; don't double-emit what the LLM also proposed.
        if (COMMAND_TYPES.includes(r.intent.type) && handled.has(r.intent.type)) {
          notes.push(`${r.intent.type}: duplicate of deterministic command`);
          continue;
        }
        out.push(r);
      }
    } else {
      const args = isRecord(call.args) ? call.args : {};
      const items = Array.isArray(args.items) ? args.items : [];
      const hintIds = [
        ...items.map((i) => (isRecord(i) && typeof i.shop_product_id === 'string' ? i.shop_product_id : '')),
        ...(Array.isArray(args.shop_product_ids) ? (args.shop_product_ids as unknown[]).map(String) : []),
      ].filter(Boolean);
      const phrase = items.map((i) => (isRecord(i) && typeof i.spoken === 'string' ? i.spoken : '')).find(Boolean);
      out.push(clarification(pool, { hintIds, phrase }));
    }
  }

  // A bill item named only by "idhu" / "this" (no camera at the counter): which item? The chip adds
  // the number heard to the bill. Never left out silently.
  if (input.mode === 'owner' && !pool.scan) {
    for (const l of pool.lists) {
      if (l.role || !l.deictic) continue;
      notes.push(`segment ${l.index} "${l.raw}": bill item named only by "this"`);
      out.push(clarification(pool, { index: l.index, kind: 'name', then: 'add_items', qty: l.explicitQty && !l.suspect ? l.spokenQty : undefined }));
    }
  }

  // "half Maggi", "250 ml oil", "oil": one question, never a line.
  for (const l of pool.lists) {
    if (!l.packDoubt || l.role) continue;
    notes.push(`segment ${l.index} "${l.raw}": ${l.packDoubt.kind}`);
    out.push(packClarification(pool, l.index, l.packDoubt));
  }

  // A segment whose number cannot be a quantity ("4821", "500 Maggi") always gets a question, even
  // when the LLM was never asked about it or silently skipped it.
  for (const l of pool.lists) {
    if (!l.suspect || l.role) continue;
    if (out.some((p) => p.intent.type === 'ask_clarification' && p.position === l.index)) continue;
    notes.push(`segment ${l.index} "${l.raw}": ${l.doubt ? 'a doubled number is never a quantity' : 'number is not a plausible quantity'}`);
    // "Britannia fifty fifty" and no item is called "50-50": which item, and how many, are both open.
    out.push(clarification(pool, { index: l.index, kind: l.doubt ? (l.candidates.length ? 'which' : 'repeat') : l.candidates.length ? 'quantity' : 'repeat' }));
  }

  // Merge with deterministic commands in spoken order (stable).
  const merged = [...deterministic, ...out]
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.position - b.p.position || a.i - b.i)
    .map((x) => x.p);

  // Collapse repeated generic clarifications caused by several bad calls.
  const final: PositionedIntent[] = [];
  const seenClar = new Set<string>();
  for (const p of merged) {
    if (p.intent.type === 'ask_clarification') {
      const key = p.intent.spoken_phrase + '|' + p.intent.options.map((o) => o.shop_product_id).join(',');
      if (seenClar.has(key)) continue;
      seenClar.add(key);
    }
    final.push(p);
  }
  if (final.length === 0) final.push(clarification(pool));
  return { intents: final, notes };
}
