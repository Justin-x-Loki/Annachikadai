import { describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import type { VoiceContext, VoiceMode } from '../../contracts/voice.ts';
import type { ProposedCall } from '../types.ts';
import { validateCalls } from '../validate.ts';
import { segmentsFor } from './helpers.ts';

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
    const owner = run('owner', 'Fortune oil irukka', [call('query_stock', { shop_product_ids: ['sp-fortune1'] })]);
    expect(owner.map((i) => i.type)).toEqual(['ask_clarification']);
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
