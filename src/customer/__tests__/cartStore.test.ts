import { describe, expect, it, vi } from 'vitest';

import type { Intent } from '@shared/contracts/intents.ts';
import type { CatalogueItem } from '@shared/contracts/types.ts';

import { addToLines, applyIntentsToLines, removeFromLines, setQtyInLines, totalOf } from '../cartStore';

vi.mock('@/lib/db', () => ({ placeOrder: vi.fn() }));

const item = (id: string, price: number): CatalogueItem => ({
  shop_product_id: id,
  product_id: `p-${id}`,
  name: id,
  brand: null,
  category: 'c',
  pack_size: 1,
  unit: 'pcs',
  is_loose: false,
  price_paise: price,
  mrp_paise: price,
  stock: 10,
  reorder_level: 2,
});
const cat = new Map([
  ['a', item('a', 1000)],
  ['b', item('b', 250)],
]);
const addIntent = (id: string, qty: number): Intent => ({
  type: 'add_items',
  items: [{ shop_product_id: id, qty, unit: 'pcs', spoken: id, confidence: 1 }],
});

describe('cart reducers', () => {
  it('adds and merges duplicates', () => {
    let l = addToLines([], cat.get('a')!, 1);
    l = addToLines(l, cat.get('a')!, 2);
    expect(l).toHaveLength(1);
    expect(l[0].qty).toBe(3);
    expect(l[0].amount_paise).toBe(3000);
  });
  it('handles fractional qty without float noise', () => {
    let l = addToLines([], item('x', 100), 0.1);
    l = addToLines(l, item('x', 100), 0.2);
    expect(l[0].qty).toBe(0.3);
  });
  it('removes by id and last', () => {
    const l = applyIntentsToLines([], [addIntent('a', 1), addIntent('b', 1)], cat);
    expect(removeFromLines(l, 'last').map((x) => x.shop_product_id)).toEqual(['a']);
    expect(removeFromLines(l, 'a').map((x) => x.shop_product_id)).toEqual(['b']);
  });
  it('set_qty updates amount; zero removes', () => {
    const l = applyIntentsToLines([], [addIntent('a', 1)], cat);
    expect(setQtyInLines(l, 'a', 4)[0].amount_paise).toBe(4000);
    expect(setQtyInLines(l, 'a', 0)).toHaveLength(0);
  });
  it('applyIntents ignores bill_no, unknown products and other intents', () => {
    const add = { ...(addIntent('a', 2) as Extract<Intent, { type: 'add_items' }>), bill_no: 3 };
    const intents: Intent[] = [
      add,
      addIntent('zzz', 1),
      { type: 'set_qty', shop_product_id: 'a', qty: 5, bill_no: 2 },
      { type: 'place_order' },
    ];
    const l = applyIntentsToLines([], intents, cat);
    expect(l).toHaveLength(1);
    expect(l[0].qty).toBe(5);
    expect(totalOf(l)).toBe(5000);
  });
});
