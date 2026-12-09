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
import type { ItemRole, ParsedQuantity } from '../contracts/lang.ts';
import type { Language, Unit } from '../contracts/types.ts';
import {
  IntentItemSchema,
  IntentSchema,
  LOW_CONFIDENCE,
  ReceiveStockItemSchema,
  type Choice,
  type Intent,
  type IntentType,
  type ReceiveStockItem,
} from '../contracts/intents.ts';
import type { VoiceContext, VoiceMode } from '../contracts/voice.ts';
import { clarifyText, type ClarifyKind } from './echo-text.ts';
import { intentTypesFor } from './tools.ts';
import type { CandidateLine, ProposedCall, SegmentInfo } from './types.ts';

const COMMAND_TYPES: readonly IntentType[] = [
  'switch_bill', 'close_bill', 'cancel_bill', 'mark_order_ready', 'pickup_order', 'mark_paid', 'briefing',
];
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
  then?: 'add_items' | 'set_qty' | 'query_stock' | 'receive_stock';
  /** Quantity heard, applied to the chosen option. */
  qty?: number;
}

/** Clarification with a fixed localised question; options = best candidates of the segment, padded. */
function clarification(pool: Pool, a: ClarifyArgs = {}): PositionedIntent {
  const hintIds = a.hintIds ?? [];
  let list = a.index !== undefined ? pool.lists.find((l) => l.index === a.index) : undefined;
  list ??= pool.lists.find((l) => hintIds.some((id) => l.candidates.some((c) => c.shop_product_id === id)));
  list ??= a.phrase ? pool.lists.find((l) => l.raw === a.phrase) : undefined;
  list ??= pool.lists.find((l) => l.candidates.length > 0) ?? pool.lists[0];
  const own: Choice[] = a.first ? [a.first] : [];
  for (const o of list ? optionsFrom(list.candidates) : []) if (!own.some((x) => x.shop_product_id === o.shop_product_id)) own.push(o);
  const options = padOptions(own, pool.fallback);
  const spoken = a.phrase ?? list?.raw ?? '';
  return {
    position: list?.index ?? Number.MAX_SAFE_INTEGER,
    intent: {
      type: 'ask_clarification',
      question: clarifyText(pool.language, a.kind ?? (own.length ? 'which' : 'repeat')),
      options,
      spoken_phrase: spoken,
      then: a.then ?? 'add_items',
      ...(a.qty !== undefined && a.qty > 0 ? { qty: a.qty } : {}),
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
    if (qtyTooLarge(it.qty, it.unit) || (pool.labels.has(it.shop_product_id) && fromSuspect)) {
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
      items.push(it);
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
  if (items.length === 0) return quantityQuestions.length && !rejected ? quantityQuestions : null;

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

/** Turns one proposed call into a validated intent, or null (caller downgrades to a clarification). */
function validateCall(call: ProposedCall, input: ValidateInput, pool: Pool, notes: string[]): PositionedIntent[] | null {
  const { mode } = input;
  if (!call.parsed || !isRecord(call.args)) {
    notes.push(`${call.name}: unparseable arguments`);
    return null;
  }
  const type = call.name as IntentType;
  if (!intentTypesFor(mode).includes(type)) {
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
      if (parsed.success && pool.labels.has(parsed.data.shop_product_id) && !qtyTooLarge(parsed.data.qty, null, MAX_RECEIVE_QTY)) items.push(parsed.data);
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
      ...(typeof args.qty === 'number' && args.qty > 0 && !qtyTooLarge(args.qty, null) ? { qty: args.qty } : {}),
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
  if (mode === 'customer' && 'bill_no' in intent) delete (intent as { bill_no?: number }).bill_no;
  if (intent.type === 'remove_item' && intent.target !== 'last' && !pool.labels.has(intent.target)) {
    notes.push(`remove_item: unknown id ${intent.target}`);
    return null;
  }
  if (intent.type === 'set_qty' && !pool.labels.has(intent.shop_product_id)) {
    notes.push(`set_qty: unknown id ${intent.shop_product_id}`);
    return null;
  }
  if (intent.type === 'set_qty' && qtyTooLarge(intent.qty, null)) {
    notes.push(`set_qty: quantity ${intent.qty} is not a plausible quantity`);
    const label = pool.labels.get(intent.shop_product_id) as string;
    return [clarification(pool, { kind: 'quantity', hintIds: [intent.shop_product_id], first: { shop_product_id: intent.shop_product_id, label } })];
  }
  const ids = intent.type === 'remove_item' && intent.target !== 'last' ? [intent.target] : intent.type === 'set_qty' ? [intent.shop_product_id] : [];
  return [{ intent, position: ids.length ? positionOf(pool, ids) : Number.MAX_SAFE_INTEGER }];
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
    }
  }
  return out;
}

/** One line per product: "10 Surf, 5 Surf" becomes 15. */
function mergeReceived(items: readonly ReceiveStockItem[]): ReceiveStockItem[] {
  const out: ReceiveStockItem[] = [];
  for (const it of items) {
    const cur = out.find((o) => o.shop_product_id === it.shop_product_id);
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
 * Anything less becomes a clarification whose `then` is the role, so the chip finishes the same action.
 */
export function roleIntents(pool: Pool, notes: string[]): PositionedIntent[] {
  const out: PositionedIntent[] = [];
  let run: { items: ReceiveStockItem[]; position: number } | null = null;
  const flush = (): void => {
    if (run) out.push({ position: run.position, intent: { type: 'receive_stock', items: mergeReceived(run.items) } });
    run = null;
  };
  for (const l of pool.lists) {
    if (l.role !== 'receive_stock') flush();
    if (!l.role) continue;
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
    // receive_stock
    const heard = best && l.explicitQty && !l.suspect ? best.qty : undefined;
    if (!best || !usable || !best.locked || best.score < LOW_CONFIDENCE) {
      notes.push(`stock receipt "${l.raw}": product not certain`);
      out.push(clarification(pool, { index: l.index, then: 'receive_stock', qty: heard, kind: l.suspect ? 'quantity' : undefined }));
    } else if (heard === undefined) {
      notes.push(`stock receipt "${l.raw}": no plausible quantity heard`);
      out.push(clarification(pool, { index: l.index, then: 'receive_stock', kind: 'quantity', first: { shop_product_id: best.shop_product_id, label: best.label } }));
    } else {
      run ??= { items: [], position: l.index };
      run.items.push({ shop_product_id: best.shop_product_id, qty: heard });
    }
  }
  flush();
  return out;
}

export function validateCalls(input: ValidateInput): ValidateResult {
  const notes: string[] = [];
  const pool = buildPool(input);
  const deterministic = input.mode === 'owner' ? commandIntents(input.segments, input.context) : [];
  const handled = new Set<IntentType>(deterministic.map((d) => d.intent.type));
  const out: PositionedIntent[] = input.mode === 'owner' ? roleIntents(pool, notes) : [];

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

  // A segment whose number cannot be a quantity ("4821", "500 Maggi") always gets a question, even
  // when the LLM was never asked about it or silently skipped it.
  for (const l of pool.lists) {
    if (!l.suspect || l.role) continue;
    if (out.some((p) => p.intent.type === 'ask_clarification' && p.position === l.index)) continue;
    notes.push(`segment ${l.index} "${l.raw}": number is not a plausible quantity`);
    out.push(clarification(pool, { index: l.index, kind: l.candidates.length ? 'quantity' : 'repeat' }));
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
