import type { Intent } from '@shared/contracts/intents.ts';
import type { CatalogueItem } from '@shared/contracts/types.ts';
import { describe, expect, it } from 'vitest';

import { applyIntents, EMPTY_BILLS, type BillsState } from '../applyIntents.ts';
import { echoFor } from '../echo.ts';
import { summariseIntents } from '../transcript.ts';

const item = (id: string, name: string, over: Partial<CatalogueItem> = {}): CatalogueItem => ({
  shop_product_id: id,
  product_id: `p-${id}`,
  name,
  brand: null,
  category: 'x',
  pack_size: 1,
  unit: 'l',
  is_loose: false,
  price_paise: 10000,
  mrp_paise: 10000,
  stock: 5,
  reorder_level: 1,
  ...over,
});
const sugar = item('sugar', 'Sugar (loose)', { is_loose: true, pack_size: null, unit: 'kg' });
const oil = item('oil', 'Fortune Rice Bran Oil 1 L');
const surf = item('surf', 'Surf Excel 500 g', { pack_size: 500, unit: 'g' });
const cat = new Map([sugar, oil, surf].map((c) => [c.shop_product_id, c]));
let seq = 0;
const id = () => `id-${++seq}`;

function run(intents: Intent[], before: BillsState = EMPTY_BILLS) {
  const after = applyIntents(before, intents, cat, id).state;
  return { text: summariseIntents(intents, cat, before, after), after };
}

describe('summariseIntents', () => {
  it('builds the cleaned line from resolved intents, not from the transcript', () => {
    const { text } = run([
      { type: 'switch_bill', bill_no: 1 },
      {
        type: 'add_items',
        items: [
          { shop_product_id: 'sugar', qty: 2, unit: 'kg', spoken: 'rendu kilo sarkkarai', confidence: 0.92 },
          { shop_product_id: 'oil', qty: 1, unit: 'l', spoken: 'fortune oil one litre', confidence: 0.9 },
        ],
      },
    ]);
    expect(text).toBe('Bill 1 · 2 kg Sugar · 1 Fortune Rice Bran Oil 1 L');
  });

  it('uses the sticky bill when none is named and converts grams of loose goods', () => {
    const first = run([{ type: 'switch_bill', bill_no: 2 }]);
    expect(first.text).toBe('Bill 2');
    const { text } = run(
      [{ type: 'add_items', items: [{ shop_product_id: 'sugar', qty: 500, unit: 'g', spoken: 'x', confidence: 1 }] }],
      first.after,
    );
    expect(text).toBe('Bill 2 · 0.5 kg Sugar');
  });

  it('counts pack goods in packs', () => {
    const { text } = run([
      { type: 'add_items', bill_no: 3, items: [{ shop_product_id: 'surf', qty: 1, unit: 'kg', spoken: 'x', confidence: 1 }] },
    ]);
    expect(text).toBe('Bill 3 · 2 Surf Excel 500 g');
  });

  it('describes remove, set quantity, close, cancel and order ready', () => {
    const base = run([{ type: 'add_items', bill_no: 1, items: [{ shop_product_id: 'surf', qty: 1, unit: 'pcs', spoken: 'x', confidence: 1 }] }]).after;
    expect(run([{ type: 'remove_item', target: 'surf' }], base).text).toBe('Bill 1 · remove Surf Excel 500 g');
    expect(run([{ type: 'remove_item', target: 'last' }], base).text).toBe('Bill 1 · remove last item');
    expect(run([{ type: 'set_qty', shop_product_id: 'surf', qty: 3 }], base).text).toBe('Bill 1 · Surf Excel 500 g × 3');
    expect(run([{ type: 'close_bill', bill_no: 1 }], base).text).toBe('Bill 1 · close');
    expect(run([{ type: 'cancel_bill', bill_no: 1 }], base).text).toBe('Bill 1 · cancel');
    expect(run([{ type: 'mark_order_ready', order_code: '4821' }]).text).toBe('Order 4821 ready');
  });

  it('returns null when there is nothing to summarise (unknown ids, clarification only)', () => {
    expect(
      run([{ type: 'add_items', items: [{ shop_product_id: 'nope', qty: 1, unit: 'pcs', spoken: 'x', confidence: 1 }] }]).text,
    ).toBeNull();
    expect(
      run([{ type: 'ask_clarification', question: 'Which one?', options: [], spoken_phrase: 'urpalage', then: 'add_items' }]).text,
    ).toBeNull();
  });
});

describe('summariseIntents: hands-free owner intents', () => {
  it('names pickup, payment, stock and briefing without a bill prefix', () => {
    expect(run([{ type: 'pickup_order', order_code: '0421' }]).text).toBe('Order 0421 pickup');
    expect(run([{ type: 'mark_paid', mode: 'cash' }]).text).toBe('paid CASH');
    expect(run([{ type: 'mark_paid', mode: 'upi', mode_inferred: true }]).text).toBe('paid');
    expect(run([{ type: 'query_stock', shop_product_ids: ['surf'], shop_product_id: 'surf' }]).text).toBe('stock? Surf Excel 500 g');
    expect(
      run([{ type: 'receive_stock', items: [{ shop_product_id: 'surf', qty: 10 }, { shop_product_id: 'sugar', qty: 50 }] }]).text,
    ).toBe('stock in: 10 Surf Excel 500 g, 50 kg Sugar');
    expect(run([{ type: 'briefing', action: 'play' }]).text).toBe('briefing');
  });
});

describe('echoFor', () => {
  const ask: Intent = { type: 'ask_clarification', question: 'எந்த பொருள்?', options: [], spoken_phrase: 'urpalage', then: 'add_items' };

  it('passes the server echo through untouched (localised text, no client override)', () => {
    expect(echoFor({ echo_text: 'பில் 1, 2 பொருள், ₹263.00', intents: [{ type: 'switch_bill', bill_no: 1 }] })).toBe(
      'பில் 1, 2 பொருள், ₹263.00',
    );
  });

  it('speaks the clarification question, never the garbled phrase', () => {
    expect(echoFor({ echo_text: 'urpalage', intents: [ask] })).toBe('எந்த பொருள்?');
    expect(echoFor({ echo_text: '  ', intents: [ask] })).toBe('எந்த பொருள்?');
    expect(echoFor({ echo_text: 'பில் 1. எந்த பொருள்?', intents: [ask] })).toBe('பில் 1. எந்த பொருள்?');
  });
});
