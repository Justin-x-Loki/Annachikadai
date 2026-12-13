import { describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import type { VoiceContext, VoiceMode } from '../../contracts/voice.ts';
import type { ProposedCall } from '../types.ts';
import type { Language } from '../../contracts/types.ts';
import { CLARIFY_TEXTS, clarifyText } from '../echo-text.ts';
import { catalogueDigest } from '../segments.ts';
import { DIGEST_CONFIDENCE_CAP, isSuspectQuantity, MAX_ITEM_QTY, qtyTooLarge, validateCalls } from '../validate.ts';
import { build, catalogue, segmentsFor } from './helpers.ts';

const call = (name: string, args: unknown): ProposedCall => ({ name, args, parsed: true });
const ctx = (over: Partial<VoiceContext> = {}): VoiceContext => ({ open_bills: [], ...over });

function run(mode: VoiceMode, text: string, calls: ProposedCall[], context = ctx()): Intent[] {
  return validateCalls({ mode, calls, segments: segmentsFor(text), context }).intents.map((p) => p.intent);
}

const item = (id: string, over: Record<string, unknown> = {}) => ({
  shop_product_id: id,
  qty: 1,
  unit: 'pcs',
  spoken: 'x',
  confidence: 0.9,
  ...over,
});

describe('validateCalls', () => {
  it('passes a valid add_items through unchanged', () => {
    const out = run('owner', 'rendu kilo sakkarai', [call('add_items', { items: [item('sp-sugar', { qty: 2, unit: 'kg' })] })]);
    expect(out).toEqual([{ type: 'add_items', items: [item('sp-sugar', { qty: 2, unit: 'kg' })] }]);
  });

  it('downgrades an unknown product id to ask_clarification with the candidates as options', () => {
    const out = run('owner', 'Surf', [call('add_items', { items: [item('sp-made-up', { spoken: 'Surf' })] })]);
    expect(out).toHaveLength(1);
    const c = out[0];
    expect(c?.type).toBe('ask_clarification');
    if (c?.type !== 'ask_clarification') return;
    expect(c.options.map((o) => o.shop_product_id)).toEqual(expect.arrayContaining(['sp-surf500', 'sp-surf1000']));
    expect(c.then).toBe('add_items');
  });

  it('drops only the bad item and asks about it when others are fine', () => {
    const out = run('owner', 'sakkarai, Surf', [
      call('add_items', { items: [item('sp-sugar'), item('sp-nope', { spoken: 'Surf' })] }),
    ]);
    expect(out.map((i) => i.type)).toEqual(['add_items', 'ask_clarification']);
    expect(out[0]?.type === 'add_items' && out[0].items.map((i) => i.shop_product_id)).toEqual(['sp-sugar']);
  });

  it('treats qty <= 0 as invalid', () => {
    const out = run('owner', 'sakkarai', [call('add_items', { items: [item('sp-sugar', { qty: 0 })] })]);
    expect(out.map((i) => i.type)).toEqual(['ask_clarification']);
  });

  it('rejects bill_no 6', () => {
    const out = run('owner', 'sakkarai', [call('add_items', { bill_no: 6, items: [item('sp-sugar')] })]);
    expect(out.map((i) => i.type)).toEqual(['ask_clarification']);
    const sw = run('owner', 'sakkarai', [call('close_bill', { bill_no: 6 })]);
    expect(sw.map((i) => i.type)).toEqual(['ask_clarification']);
  });

  it('turns unparseable JSON into ask_clarification', () => {
    const out = run('owner', 'Surf', [{ name: 'add_items', args: undefined, parsed: false }]);
    expect(out.map((i) => i.type)).toEqual(['ask_clarification']);
  });

  it('rejects an intent that is not allowed in the mode', () => {
    const owner = run('owner', 'order pannunga', [call('place_order', {})]);
    expect(owner.map((i) => i.type)).toEqual(['ask_clarification']);
    for (const [name, args] of [
      ['pickup_order', { order_code: '4821' }],
      ['mark_paid', { mode: 'cash' }],
      ['receive_stock', { items: [{ shop_product_id: 'sp-sugar', qty: 5 }] }],
      ['briefing', { action: 'play' }],
    ] as const) {
      expect(run('customer', 'sakkarai', [call(name, args)]).map((i) => i.type), name).toEqual(['ask_clarification']);
    }
    const customer = run('customer', 'Bill 1 close', [call('close_bill', { bill_no: 1 })]);
    expect(customer.map((i) => i.type)).toEqual(['ask_clarification']);
    const unknownTool = run('owner', 'Surf', [call('delete_everything', {})]);
    expect(unknownTool.map((i) => i.type)).toEqual(['ask_clarification']);
  });

  it('adds alternatives for items below the confidence threshold', () => {
    const out = run('owner', 'Surf', [call('add_items', { items: [item('sp-surf500', { confidence: 0.6, spoken: 'Surf' })] })]);
    const add = out[0];
    expect(add?.type).toBe('add_items');
    if (add?.type !== 'add_items') return;
    expect(add.alternatives?.['sp-surf500']?.map((c) => c.shop_product_id)).toContain('sp-surf1000');
    expect(add.alternatives?.['sp-surf500']?.map((c) => c.shop_product_id)).not.toContain('sp-surf500');
  });

  it('gives no alternatives to confident items', () => {
    const out = run('owner', 'Surf', [call('add_items', { items: [item('sp-surf500', { confidence: 0.9 })] })]);
    expect(out[0]?.type === 'add_items' && out[0].alternatives).toBeFalsy();
  });

  it('emits deterministic commands in spoken order, merged with LLM intents', () => {
    const out = run('owner', 'Bill 1, rendu kilo sakkarai, Bill 2, chhota Surf, Bill 1 close', [
      call('switch_bill', { bill_no: 1 }), // duplicate of the deterministic command: ignored
      call('add_items', { items: [item('sp-sugar', { qty: 2, unit: 'kg' })] }),
      call('add_items', { bill_no: 2, items: [item('sp-surf500')] }),
      call('close_bill', { bill_no: 1 }),
    ]);
    expect(out.map((i) => i.type)).toEqual(['switch_bill', 'add_items', 'switch_bill', 'add_items', 'close_bill']);
    expect(out[0]).toEqual({ type: 'switch_bill', bill_no: 1 });
    expect(out[4]).toEqual({ type: 'close_bill', bill_no: 1 });
  });

  it('commands alone need no LLM calls', () => {
    const out = run('owner', 'Bill 2 cancel, 4821 ready', []);
    expect(out).toEqual([
      { type: 'cancel_bill', bill_no: 2 },
      { type: 'mark_order_ready', order_code: '4821' },
    ]);
  });

  it('validates ids for remove_item / set_qty against candidates and bill lines', () => {
    const lines = ctx({
      active_bill: 1,
      open_bills: [1],
      bill_lines: [{ bill_no: 1, lines: [{ shop_product_id: 'sp-maggi', name: 'Maggi', qty: 2 }] }],
    });
    expect(run('owner', 'maggi hatao', [call('remove_item', { target: 'sp-maggi' })], lines)[0]?.type).toBe('remove_item');
    expect(run('owner', 'last wala hatao', [call('remove_item', { target: 'last' })], lines)[0]?.type).toBe('remove_item');
    expect(run('owner', 'maggi', [call('set_qty', { shop_product_id: 'sp-ghost', qty: 3 })], lines)[0]?.type).toBe('ask_clarification');
    expect(run('owner', 'maggi', [call('set_qty', { shop_product_id: 'sp-maggi', qty: 3 })], lines)[0]).toEqual({
      type: 'set_qty',
      shop_product_id: 'sp-maggi',
      qty: 3,
    });
  });

  it('filters query_stock ids and strips bill_no in customer mode', () => {
    const q = run('customer', 'Fortune oil irukka', [call('query_stock', { shop_product_ids: ['sp-fortune1', 'sp-ghost'] })]);
    expect(q).toEqual([{ type: 'query_stock', shop_product_ids: ['sp-fortune1'] }]);
    const a = run('customer', 'sakkarai', [call('add_items', { bill_no: 3, items: [item('sp-sugar')] })]);
    expect(a[0]?.type === 'add_items' && a[0].bill_no).toBeFalsy();
  });

  it('never returns an empty list', () => {
    expect(run('owner', 'hmm', []).map((i) => i.type)).toEqual(['ask_clarification']);
  });
});

// ---------------------------------------------------------------------------------------------
// Round 3: quantity cap, LLM rescue (catalogue digest), fixed clarification strings
// ---------------------------------------------------------------------------------------------

/** validateCalls the way the pipeline calls it: language, fallback chips and (when weak) the digest. */
function full(mode: VoiceMode, text: string, calls: ProposedCall[], opts: { language?: Language; context?: VoiceContext } = {}) {
  const built = build(text);
  const weak = built.segments.some((s) => s.type === 'item' && s.weak);
  const res = validateCalls({
    mode,
    calls,
    segments: built.segments,
    context: opts.context ?? ctx(),
    language: opts.language,
    fallbackOptions: built.fallbackOptions,
    digest: weak ? catalogueDigest(catalogue) : undefined,
  });
  return { intents: res.intents.map((p) => p.intent), notes: res.notes, built };
}
const ids = (rows: readonly { shop_product_id: string }[]): string[] => rows.map((o) => o.shop_product_id);

describe('quantity cap', () => {
  it('knows which numbers cannot be quantities', () => {
    expect(MAX_ITEM_QTY).toBe(200);
    expect(isSuspectQuantity({ value: 4821, unit: null, explicit: true })).toBe(true);
    expect(isSuspectQuantity({ value: 1000, unit: null, explicit: true })).toBe(true);
    expect(isSuspectQuantity({ value: 201, unit: 'pcs', explicit: true })).toBe(true);
    expect(isSuspectQuantity({ value: 250, unit: 'kg', explicit: true })).toBe(true);
    expect(isSuspectQuantity({ value: 200, unit: null, explicit: true })).toBe(false);
    expect(isSuspectQuantity({ value: 250, unit: 'g', explicit: true })).toBe(false); // 250 g of sugar
    expect(isSuspectQuantity({ value: 750, unit: 'ml', explicit: true })).toBe(false);
    expect(isSuspectQuantity({ value: 1, unit: null, explicit: false })).toBe(false);
    expect(qtyTooLarge(0.25, 'kg')).toBe(false);
    expect(qtyTooLarge(201, 'pcs')).toBe(true);
  });

  it('"4821" alone becomes a clarification with a fixed question, never an item', () => {
    const { intents, built } = full('owner', '4821', []);
    expect(built.segments[0]).toMatchObject({ type: 'item', qty_suspect: true });
    expect(intents).toHaveLength(1);
    const c = intents[0];
    expect(c?.type).toBe('ask_clarification');
    if (c?.type !== 'ask_clarification') return;
    expect(c.question).toBe(clarifyText('en', 'repeat'));
    expect(c.options.length).toBeGreaterThanOrEqual(2);
    expect(c.qty).toBeUndefined();
  });

  it('"4821 Maggi": the LLM may not add it, whatever quantity it proposes', () => {
    for (const qty of [4821, 1]) {
      const { intents } = full('owner', '4821 Maggi', [call('add_items', { items: [item('sp-maggi', { qty, spoken: '4821 Maggi' })] })]);
      expect(intents.map((i) => i.type)).toEqual(['ask_clarification']);
      const c = intents[0];
      if (c?.type !== 'ask_clarification') return;
      expect(c.question).toBe(clarifyText('en', 'quantity'));
      expect(c.options[0]?.shop_product_id).toBe('sp-maggi');
      expect(c.options.length).toBeGreaterThanOrEqual(2);
      expect(c.qty).toBeUndefined();
    }
    // Even when the LLM says nothing at all about the segment.
    expect(full('owner', '4821 Maggi', []).intents.map((i) => i.type)).toEqual(['ask_clarification']);
  });

  it('rejects an LLM quantity above 200 but keeps the other items', () => {
    const { intents } = full('owner', 'sakkarai, Maggi', [
      call('add_items', { items: [item('sp-sugar', { qty: 2, unit: 'kg' }), item('sp-maggi', { qty: 500, spoken: 'Maggi' })] }),
    ]);
    expect(intents.map((i) => i.type)).toEqual(['add_items', 'ask_clarification']);
    expect(intents[0]?.type === 'add_items' && ids(intents[0].items)).toEqual(['sp-sugar']);
    const c = intents[1];
    expect(c?.type === 'ask_clarification' && c.question).toBe(clarifyText('en', 'quantity'));
    expect(c?.type === 'ask_clarification' && c.options[0]?.shop_product_id).toBe('sp-maggi');
  });

  it('accepts ordinary quantities, including grams of loose goods', () => {
    const { intents } = full('owner', '250 grams sakkarai, 200 Maggi', [
      call('add_items', { items: [item('sp-sugar', { qty: 0.25, unit: 'kg' }), item('sp-maggi', { qty: 200 })] }),
    ]);
    expect(intents.map((i) => i.type)).toEqual(['add_items']);
    expect(intents[0]?.type === 'add_items' && intents[0].items.map((i) => i.qty)).toEqual([0.25, 200]);
  });

  it('caps set_qty too', () => {
    const lines = ctx({ active_bill: 1, open_bills: [1], bill_lines: [{ bill_no: 1, lines: [{ shop_product_id: 'sp-maggi', name: 'Maggi', qty: 2 }] }] });
    const { intents } = full('owner', 'Maggi aakku', [call('set_qty', { shop_product_id: 'sp-maggi', qty: 4821 })], { context: lines });
    expect(intents.map((i) => i.type)).toEqual(['ask_clarification']);
  });
});

describe('LLM rescue: catalogue digest picks', () => {
  const pick = (over: Record<string, unknown> = {}) => item('sp-parle55', { spoken: 'urpalage', confidence: 0.95, ...over });

  it('accepts a digest id for a weak segment and caps its confidence at 0.7 ("?" line with chips)', () => {
    const { intents, built, notes } = full('owner', 'urpalage', [call('add_items', { items: [pick()] })]);
    expect(built.segments[0]).toMatchObject({ type: 'item', weak: true });
    expect(intents).toHaveLength(1);
    const add = intents[0];
    expect(add?.type).toBe('add_items');
    if (add?.type !== 'add_items') return;
    expect(add.items[0]).toMatchObject({ shop_product_id: 'sp-parle55', confidence: DIGEST_CONFIDENCE_CAP });
    expect(DIGEST_CONFIDENCE_CAP).toBe(0.7);
    const chips = add.alternatives?.['sp-parle55'] ?? [];
    expect(chips.length).toBeGreaterThanOrEqual(1);
    expect(ids(chips)).not.toContain('sp-parle55');
    expect(notes.join(' ')).toContain('digest pick');
  });

  it('keeps a lower LLM confidence as is', () => {
    const { intents } = full('owner', 'urpalage', [call('add_items', { items: [pick({ confidence: 0.4 })] })]);
    expect(intents[0]?.type === 'add_items' && intents[0].items[0]?.confidence).toBe(0.4);
  });

  it('refuses digest ids when no segment is weak', () => {
    // "Surf" has good candidates: Parle-G is not among them, and there is no weak segment to rescue.
    const { intents, built } = full('owner', 'Surf', [call('add_items', { items: [pick({ spoken: 'Surf' })] })]);
    expect(built.segments.some((s) => s.type === 'item' && s.weak)).toBe(false);
    expect(intents.map((i) => i.type)).toEqual(['ask_clarification']);
  });

  it('accepts at most one digest pick per weak segment', () => {
    const { intents } = full('owner', 'urpalage, Surf', [
      call('add_items', {
        items: [pick(), item('sp-colgate', { spoken: 'Surf', confidence: 0.9 }), item('sp-surf500', { spoken: 'Surf', confidence: 0.6 })],
      }),
    ]);
    const add = intents[0];
    expect(add?.type === 'add_items' && ids(add.items)).toEqual(['sp-parle55', 'sp-surf500']);
    expect(intents[1]?.type).toBe('ask_clarification'); // the second digest id had no weak segment left
  });

  it('still rejects ids that are in neither the candidates nor the digest', () => {
    const { intents } = full('owner', 'urpalage', [call('add_items', { items: [item('sp-made-up', { spoken: 'urpalage' })] })]);
    expect(intents.map((i) => i.type)).toEqual(['ask_clarification']);
  });

  it('does not let a digest pick dodge the quantity cap', () => {
    const { intents } = full('owner', 'urpalage', [call('add_items', { items: [pick({ qty: 900 })] })]);
    expect(intents.map((i) => i.type)).toEqual(['ask_clarification']);
    expect(intents[0]?.type === 'ask_clarification' && intents[0].question).toBe(clarifyText('en', 'quantity'));
  });
});

describe('fixed clarification strings', () => {
  const llmAsk = (over: Record<string, unknown> = {}) =>
    call('ask_clarification', { question: 'enna porul? Sariyaana item sollunga', options: [], spoken_phrase: 'urpalage', then: 'add_items', ...over });

  it('never passes the LLM free-text question through, and always offers at least two options', () => {
    for (const language of ['en', 'ta', 'hi'] as const) {
      const { intents } = full('owner', 'urpalage', [llmAsk()], { language });
      const c = intents[0];
      expect(c?.type).toBe('ask_clarification');
      if (c?.type !== 'ask_clarification') return;
      expect(c.question).toBe(clarifyText(language, 'repeat'));
      expect(c.question).not.toContain('enna porul');
      expect(c.options.length).toBeGreaterThanOrEqual(2);
      expect(c.spoken_phrase).toBe('urpalage');
    }
  });

  it('uses "which one" when the segment has candidates, with catalogue labels (not LLM labels)', () => {
    const { intents } = full(
      'owner',
      'Surf',
      [llmAsk({ spoken_phrase: 'Surf', options: [{ shop_product_id: 'sp-surf500', label: 'ignore me' }, { shop_product_id: 'sp-ghost', label: 'x' }] })],
      { language: 'hi' },
    );
    const c = intents[0];
    if (c?.type !== 'ask_clarification') throw new Error('expected a clarification');
    expect(c.question).toBe(clarifyText('hi', 'which'));
    expect(c.options[0]).toEqual({ shop_product_id: 'sp-surf500', label: 'Surf Excel 500 g' });
    expect(c.options.length).toBeGreaterThanOrEqual(2);
  });

  it('falls back to the segment candidates when the LLM offers no valid option', () => {
    const { intents } = full('owner', 'Surf', [llmAsk({ spoken_phrase: 'Surf' })]);
    const c = intents[0];
    if (c?.type !== 'ask_clarification') throw new Error('expected a clarification');
    expect(ids(c.options)).toEqual(expect.arrayContaining(['sp-surf500', 'sp-surf1000']));
    expect(c.question).toBe(clarifyText('en', 'which'));
  });

  it('every clarification question, whatever caused it, is one of the fixed strings', () => {
    const cases: [string, ProposedCall[]][] = [
      ['hmm', []],
      ['4821', []],
      ['Surf', [{ name: 'add_items', args: undefined, parsed: false }]],
      ['Surf', [call('add_items', { items: [item('sp-made-up')] })]],
      ['urpalage', [llmAsk()]],
      ['Maggi', [call('add_items', { items: [item('sp-maggi', { qty: 999 })] })]],
    ];
    for (const language of ['en', 'ta', 'hi'] as const) {
      for (const [text, calls] of cases) {
        for (const i of full('owner', text, calls, { language }).intents) {
          if (i.type !== 'ask_clarification') continue;
          expect(CLARIFY_TEXTS).toContain(i.question);
          expect(i.options.length).toBeGreaterThanOrEqual(2);
        }
      }
    }
    expect(new Set(CLARIFY_TEXTS).size).toBe(99); // 33 kinds x 3 languages (distributor mode: + 5 supply_*) (was 84: 28 kinds x 3 languages (live fixes: + 5 remove_*, packets, which_pack, which_oil) (was 60: reliability: + scan_linked, scan_stock_bill, voice_expiry, voice_offer) (was 48: 16 kinds x 3 languages (scan to bill: + scan_which_new, scan_hint, 4 scan_bill_*) (scan follow-up: + scan_one; scan-fix: + 4 scan_* kinds; round 4: + price, name)
  });
});
