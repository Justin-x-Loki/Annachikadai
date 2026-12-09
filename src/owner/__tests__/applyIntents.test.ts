import type { Intent } from '@shared/contracts/intents.ts';
import type { CatalogueItem } from '@shared/contracts/types.ts';
import { describe, expect, it } from 'vitest';

import { applyIntents, EMPTY_BILLS, lowestFreeBillNo, type BillsState, type CatalogueIndex } from '../applyIntents.ts';

function item(id: string, name: string, price: number, unit: CatalogueItem['unit'] = 'pcs'): CatalogueItem {
  return {
    shop_product_id: id,
    product_id: `p-${id}`,
    name,
    brand: null,
    category: 'x',
    pack_size: null,
    unit,
    is_loose: unit !== 'pcs',
    price_paise: price,
    mrp_paise: price,
    stock: 10,
    reorder_level: 1,
  };
}

const cat: CatalogueIndex = new Map([
  ['oil', item('oil', 'Oil 1 L', 14500)],
  ['rice', item('rice', 'Rice', 6000, 'kg')],
  ['surf-s', item('surf-s', 'Surf 500 g', 6000)],
  ['surf-l', item('surf-l', 'Surf 1 kg', 12000)],
]);

let counter = 0;
const newId = () => `id-${++counter}`;

const add = (id: string, qty = 1, extra: Partial<{ confidence: number; bill_no: 1 | 2 | 3 | 4 | 5 }> = {}): Intent => ({
  type: 'add_items',
  ...(extra.bill_no ? { bill_no: extra.bill_no } : {}),
  items: [{ shop_product_id: id, qty, unit: 'pcs', spoken: id, confidence: extra.confidence ?? 0.95 }],
});

const run = (s: BillsState, ...intents: Intent[]) => applyIntents(s, intents, cat, newId);

describe('applyIntents', () => {
  it('opens Bill 1 when nothing is active and uses shop prices', () => {
    const r = run(EMPTY_BILLS, add('oil', 2));
    expect(r.state.active).toBe(1);
    const line = r.state.bills[1]!.lines[0]!;
    expect(line).toMatchObject({ rate_paise: 14500, amount_paise: 29000, qty: 2, uncertain: false });
    expect(r.state.bills[1]!.client_bill_id).toBeTruthy();
  });

  it('handles the Bill 1 / Bill 2 / Bill 1 close sequence with a sticky bill', () => {
    let s = run(EMPTY_BILLS, { type: 'switch_bill', bill_no: 1 }, add('oil', 1), add('rice', 2)).state;
    expect(s.bills[1]!.lines).toHaveLength(2);
    s = run(s, { type: 'switch_bill', bill_no: 2 }, add('surf-s', 1)).state;
    expect(s.active).toBe(2);
    s = run(s, add('rice', 1), add('oil', 1)).state; // no bill number: goes to Bill 2
    expect(s.bills[2]!.lines.map((l) => l.shop_product_id)).toEqual(['surf-s', 'rice', 'oil']);
    expect(s.bills[1]!.lines).toHaveLength(2);
    const r = run(s, { type: 'close_bill', bill_no: 1 });
    expect(r.closeRequested).toBe(1);
    expect(r.state.bills[1]).toBeDefined(); // the store removes it once close succeeds
  });

  it('close_bill without bill_no closes the active bill; empty bills are ignored', () => {
    const s = run(EMPTY_BILLS, add('oil')).state;
    expect(run(s, { type: 'close_bill' }).closeRequested).toBe(1);
    expect(run(EMPTY_BILLS, { type: 'close_bill' }).closeRequested).toBeNull();
  });

  it('merges duplicate lines', () => {
    const s = run(EMPTY_BILLS, add('oil', 1), add('oil', 2)).state;
    expect(s.bills[1]!.lines).toHaveLength(1);
    expect(s.bills[1]!.lines[0]).toMatchObject({ qty: 3, amount_paise: 43500 });
  });

  it('removes the last added line, or a named product', () => {
    let s = run(EMPTY_BILLS, add('oil'), add('rice'), add('surf-s')).state;
    s = run(s, { type: 'remove_item', target: 'last' }).state;
    expect(s.bills[1]!.lines.map((l) => l.shop_product_id)).toEqual(['oil', 'rice']);
    s = run(s, { type: 'remove_item', target: 'oil' }).state;
    expect(s.bills[1]!.lines.map((l) => l.shop_product_id)).toEqual(['rice']);
  });

  it('set_qty updates qty and amount', () => {
    const s = run(EMPTY_BILLS, add('oil', 1), { type: 'set_qty', shop_product_id: 'oil', qty: 4 }).state;
    expect(s.bills[1]!.lines[0]).toMatchObject({ qty: 4, amount_paise: 58000 });
  });

  it('converts grams to the catalogue unit for loose goods', () => {
    const s = run(EMPTY_BILLS, {
      type: 'add_items',
      items: [{ shop_product_id: 'rice', qty: 500, unit: 'g', spoken: 'rice', confidence: 0.9 }],
    }).state;
    expect(s.bills[1]!.lines[0]).toMatchObject({ qty: 0.5, unit: 'kg', amount_paise: 3000 });
  });

  it('cancel_bill removes the bill and moves the active bill', () => {
    let s = run(EMPTY_BILLS, { type: 'switch_bill', bill_no: 1 }, add('oil'), { type: 'switch_bill', bill_no: 2 }, add('rice')).state;
    s = run(s, { type: 'cancel_bill', bill_no: 2 }).state;
    expect(s.bills[2]).toBeUndefined();
    expect(s.active).toBe(1);
    s = run(s, { type: 'cancel_bill', bill_no: 1 }).state;
    expect(s.active).toBeNull();
  });

  it('never exceeds 5 bills and ignores out-of-range bill numbers', () => {
    let s = EMPTY_BILLS;
    for (const n of [1, 2, 3, 4, 5] as const) s = run(s, { type: 'switch_bill', bill_no: n }, add('oil')).state;
    expect(Object.keys(s.bills)).toHaveLength(5);
    s = run(s, { type: 'switch_bill', bill_no: 6 as never }).state;
    expect(Object.keys(s.bills)).toHaveLength(5);
    expect(s.active).toBe(5);
  });

  it('marks low-confidence lines uncertain with choices from alternatives', () => {
    const r = run(EMPTY_BILLS, {
      type: 'add_items',
      items: [{ shop_product_id: 'surf-s', qty: 1, unit: 'pcs', spoken: 'surf', confidence: 0.6 }],
      alternatives: {
        'surf-s': [
          { shop_product_id: 'surf-s', label: 'Surf 500 g' },
          { shop_product_id: 'surf-l', label: 'Surf 1 kg' },
        ],
      },
    });
    const line = r.state.bills[1]!.lines[0]!;
    expect(line.uncertain).toBe(true);
    expect(line.choices?.map((c) => c.shop_product_id)).toEqual(['surf-s', 'surf-l']);
  });

  it('skips unknown products safely and does not open a bill for them', () => {
    const r = run(EMPTY_BILLS, add('ghost'));
    expect(r.state).toEqual(EMPTY_BILLS);
    const r2 = run(EMPTY_BILLS, add('ghost'), add('oil'));
    expect(r2.state.bills[1]!.lines).toHaveLength(1);
  });

  it('collects ordersReady and clarifications', () => {
    const q: Intent = {
      type: 'ask_clarification',
      question: 'Which Surf?',
      options: [{ shop_product_id: 'surf-s', label: '500 g' }],
      spoken_phrase: 'Which Surf?',
      then: 'add_items',
    };
    const r = run(EMPTY_BILLS, { type: 'mark_order_ready', order_code: '1234' }, q);
    expect(r.ordersReady).toEqual(['1234']);
    expect(r.clarifications).toEqual([q]);
  });

  it('does not mutate the input state', () => {
    const before = run(EMPTY_BILLS, add('oil')).state;
    const frozen = JSON.stringify(before);
    run(before, add('oil'), { type: 'remove_item', target: 'last' }, { type: 'cancel_bill', bill_no: 1 });
    expect(JSON.stringify(before)).toBe(frozen);
  });
});

describe('empty bills are free (audit 3.3)', () => {
  it('a named but empty bill is the lowest free bill', () => {
    const r = run(EMPTY_BILLS, { type: 'switch_bill', bill_no: 1 }, { type: 'switch_bill', bill_no: 2 });
    expect(lowestFreeBillNo(r.state)).toBe(1);
    const filled = run(r.state, add('oil', 1, { bill_no: 1 }));
    expect(lowestFreeBillNo(filled.state)).toBe(2);
  });

  it('items with no bill named and no active bill land on the first empty bill', () => {
    const named = run(EMPTY_BILLS, { type: 'switch_bill', bill_no: 1 }, add('oil'));
    const idle: BillsState = { bills: { ...named.state.bills, 2: { ...named.state.bills[1]!, bill_no: 2, lines: [] } }, active: null };
    const r = run(idle, add('rice', 2));
    expect(r.state.active).toBe(2);
    expect(r.state.bills[2]!.lines).toHaveLength(1);
  });
});
