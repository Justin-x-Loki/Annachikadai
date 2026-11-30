// Validation of everything the LLM proposed. The LLM only proposes; nothing it says is trusted:
// every intent is zod-parsed, every product id must be one we offered, qty > 0, bill_no 1..5,
// the intent must be allowed in the mode. Anything invalid is downgraded to `ask_clarification`
// with the candidates as options, so the sale never hard-fails.
import {
  IntentItemSchema,
  IntentSchema,
  LOW_CONFIDENCE,
  type Choice,
  type Intent,
  type IntentType,
} from '../contracts/intents.ts';
import type { VoiceContext, VoiceMode } from '../contracts/voice.ts';
import { intentTypesFor } from './tools.ts';
import type { CandidateLine, ProposedCall, SegmentInfo } from './types.ts';

const COMMAND_TYPES: readonly IntentType[] = ['switch_bill', 'close_bill', 'cancel_bill', 'mark_order_ready'];
const MAX_OPTIONS = 5;
const MAX_ALTERNATIVES = 4;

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
}

export interface ValidateResult {
  intents: PositionedIntent[];
  /** Human-readable reasons for every downgrade / drop (diagnostics only). */
  notes: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

interface Pool {
  /** id -> display label, for every id the LLM may use. */
  labels: Map<string, string>;
  /** id -> candidate-segment indices that offered it. */
  segmentsOf: Map<string, number[]>;
  /** Candidate lists per item segment, in spoken order. */
  lists: { index: number; raw: string; candidates: CandidateLine[] }[];
}

function buildPool(segments: readonly SegmentInfo[], ctx: VoiceContext): Pool {
  const labels = new Map<string, string>();
  const segmentsOf = new Map<string, number[]>();
  const lists: Pool['lists'] = [];
  for (const s of segments) {
    if (s.type !== 'item') continue;
    lists.push({ index: s.index, raw: s.raw, candidates: s.candidates });
    for (const c of s.candidates) {
      labels.set(c.shop_product_id, c.label);
      segmentsOf.set(c.shop_product_id, [...(segmentsOf.get(c.shop_product_id) ?? []), s.index]);
    }
  }
  // Lines already on the bills / cart are valid targets for remove_item / set_qty.
  const ctxLines = [...(ctx.bill_lines ?? []).flatMap((b) => b.lines), ...(ctx.cart ?? [])];
  for (const l of ctxLines) if (!labels.has(l.shop_product_id)) labels.set(l.shop_product_id, l.name);
  return { labels, segmentsOf, lists };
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

/** Generic clarification: options = best candidates of the given segment(s). */
function clarification(pool: Pool, hintIds: readonly string[] = [], phrase?: string): PositionedIntent {
  let list = pool.lists.find((l) => hintIds.some((id) => l.candidates.some((c) => c.shop_product_id === id)));
  list ??= phrase ? pool.lists.find((l) => l.raw === phrase) : undefined;
  list ??= pool.lists.find((l) => l.candidates.length > 0) ?? pool.lists[0];
  const options = list
    ? optionsFrom(list.candidates)
    : [];
  const spoken = phrase ?? list?.raw ?? '';
  return {
    position: list?.index ?? Number.MAX_SAFE_INTEGER,
    intent: {
      type: 'ask_clarification',
      question: options.length ? 'Which one did you mean?' : "Sorry, I didn't catch that. Please say it again.",
      options,
      spoken_phrase: spoken,
      then: 'add_items',
    },
  };
}

function positionOf(pool: Pool, ids: readonly string[]): number {
  let best = Number.MAX_SAFE_INTEGER;
  for (const id of ids) for (const i of pool.segmentsOf.get(id) ?? []) best = Math.min(best, i);
  return best;
}

/** Choice chips for an uncertain item: the other candidates of the segment that offered it. */
function alternativesFor(pool: Pool, id: string): Choice[] {
  const list = pool.lists.find((l) => l.candidates.some((c) => c.shop_product_id === id));
  if (!list) return [];
  return optionsFrom(list.candidates.filter((c) => c.shop_product_id !== id)).slice(0, MAX_ALTERNATIVES);
}

const validBillNo = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 5;

function fixAddItems(args: Record<string, unknown>, pool: Pool, mode: VoiceMode, notes: string[]): PositionedIntent[] | null {
  const rawItems = Array.isArray(args.items) ? args.items : [];
  const items = [];
  const rejectedIds: string[] = [];
  let rejected = false;
  let rejectedPhrase: string | undefined;
  for (const raw of rawItems) {
    const parsed = IntentItemSchema.safeParse(raw);
    const id = isRecord(raw) && typeof raw.shop_product_id === 'string' ? raw.shop_product_id : '';
    if (!parsed.success) {
      notes.push(`add_items: dropped item (${parsed.error.issues[0]?.message ?? 'invalid'})`);
      rejected = true;
      rejectedPhrase ??= isRecord(raw) && typeof raw.spoken === 'string' ? raw.spoken : undefined;
      if (id && pool.labels.has(id)) rejectedIds.push(id);
    } else if (!pool.labels.has(parsed.data.shop_product_id)) {
      notes.push(`add_items: unknown product id ${parsed.data.shop_product_id}`);
      rejected = true;
      rejectedPhrase ??= parsed.data.spoken;
    } else items.push(parsed.data);
  }
  if (items.length === 0) return null;

  const billNo = mode === 'owner' ? args.bill_no : undefined;
  if (billNo !== undefined && billNo !== null && !validBillNo(billNo)) {
    notes.push(`add_items: bill_no ${String(billNo)} out of range`);
    return null;
  }
  const alternatives: Record<string, Choice[]> = {};
  for (const it of items) {
    if (it.confidence < LOW_CONFIDENCE) {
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
  const main: PositionedIntent = { intent, position: positionOf(pool, items.map((i) => i.shop_product_id)) };
  // Items we had to drop still deserve a question, so the speaker is not silently ignored.
  return rejected ? [main, clarification(pool, rejectedIds, rejectedPhrase)] : [main];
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
    return [{ intent: { type, shop_product_ids: unique }, position: positionOf(pool, unique) }];
  }

  if (type === 'ask_clarification') {
    const options = (Array.isArray(args.options) ? args.options : [])
      .filter((o): o is Record<string, unknown> => isRecord(o) && typeof o.shop_product_id === 'string' && pool.labels.has(o.shop_product_id))
      .map((o) => ({
        shop_product_id: o.shop_product_id as string,
        label: typeof o.label === 'string' && o.label ? o.label : (pool.labels.get(o.shop_product_id as string) as string),
      }))
      .slice(0, MAX_OPTIONS);
    const candidate = {
      type,
      question: typeof args.question === 'string' && args.question ? args.question : 'Which one did you mean?',
      options,
      spoken_phrase: typeof args.spoken_phrase === 'string' ? args.spoken_phrase : '',
      then: args.then === 'set_qty' ? 'set_qty' : 'add_items',
      ...(typeof args.qty === 'number' && args.qty > 0 ? { qty: args.qty } : {}),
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
    }
  }
  return out;
}

export function validateCalls(input: ValidateInput): ValidateResult {
  const notes: string[] = [];
  const pool = buildPool(input.segments, input.context);
  const deterministic = input.mode === 'owner' ? commandIntents(input.segments, input.context) : [];
  const handled = new Set<IntentType>(deterministic.map((d) => d.intent.type));
  const out: PositionedIntent[] = [];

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
      out.push(clarification(pool, hintIds, phrase));
    }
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
  if (final.length === 0) final.push(clarification(pool, []));
  return { intents: final, notes };
}
