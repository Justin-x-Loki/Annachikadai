import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage } from '@/lib/i18n.ts';

import {
  formatStock,
  isLowStock,
  receiveStock,
  removeStock,
  searchStock,
  sortStock,
  stockTag,
  lineTag,
  stockText,
  summariseStock,
  withLevels,
  type StockItem,
} from '../stock.ts';

const adjustStock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ adjustStock }));

const it_ = (id: string, name: string, stock: number, over: Partial<StockItem> = {}): StockItem => ({
  shop_product_id: id,
  name,
  brand: null,
  category: 'staples',
  is_loose: false,
  unit: 'g',
  pack_size: 500,
  stock,
  reorder_level: 6,
  ...over,
});

const items = [
  it_('surf', 'Surf Excel 500 g', 13, { brand: 'Surf Excel', category: 'detergent' }),
  it_('maggi', 'Maggi Masala 70 g', 0, { brand: 'Maggi', category: 'snacks' }),
  it_('jaggery', 'Jaggery (loose)', 4, { is_loose: true, unit: 'kg', pack_size: null, reorder_level: 10 }),
  it_('atta', 'Aashirvaad Atta 5 kg', 6, { brand: 'Aashirvaad', unit: 'kg', pack_size: 5 }),
  it_('sugar', 'Sugar (loose)', 45, { is_loose: true, unit: 'kg', pack_size: null, reorder_level: 10 }),
];

describe('stock list logic', () => {
  it('low stock means at or below the reorder level', () => {
    expect(isLowStock({ stock: 6, reorder_level: 6 })).toBe(true);
    expect(isLowStock({ stock: 7, reorder_level: 6 })).toBe(false);
    expect(isLowStock({ stock: 0, reorder_level: 6 })).toBe(true);
    expect(isLowStock({ stock: -2, reorder_level: 6 })).toBe(true);
  });

  it('sorts low stock first (emptiest first), then the rest A to Z', () => {
    expect(sortStock(items).map((i) => i.shop_product_id)).toEqual(['maggi', 'jaggery', 'atta', 'sugar', 'surf']);
  });

  it('searches name, brand and category with every word', () => {
    expect(searchStock(items, 'surf').map((i) => i.shop_product_id)).toEqual(['surf']);
    expect(searchStock(items, 'LOOSE sug').map((i) => i.shop_product_id)).toEqual(['sugar']);
    expect(searchStock(items, 'snacks').map((i) => i.shop_product_id)).toEqual(['maggi']);
    expect(searchStock(items, '  ')).toHaveLength(items.length);
    expect(searchStock(items, 'zzz')).toEqual([]);
  });

  it('formats counts with their unit', () => {
    expect(stockText(items[0]!)).toBe('13 pkt');
    expect(stockText(items[2]!)).toBe('4 kg');
    expect(formatStock(4.5)).toBe('4.5');
    expect(formatStock(-3)).toBe('0');
  });

  it('tags counter lines only at or below the reorder level', () => {
    expect(stockTag({ stock: 0, reorder_level: 6 })).toBe('0 left');
    expect(stockTag({ stock: -1, reorder_level: 6 })).toBe('0 left');
    expect(stockTag({ stock: 4, reorder_level: 10 })).toBe('4 left');
    expect(stockTag({ stock: 6, reorder_level: 6 })).toBe('6 left');
    expect(stockTag({ stock: 7, reorder_level: 6 })).toBeNull();
    expect(stockTag(undefined)).toBeNull();
  });

  it('review r4: the counter tag follows the UI language (was always English)', () => {
    setUiLanguage('ta');
    expect(stockTag({ stock: 4, reorder_level: 10 })).toBe('4 மீதி');
    setUiLanguage('hi');
    expect(stockTag({ stock: 0, reorder_level: 6 })).toBe('0 बचे');
    setUiLanguage('en');
  });

  it('counts low and out separately', () => {
    expect(summariseStock(items)).toEqual({ total: 5, low: 2, out: 1 });
  });

  it('overlays live levels', () => {
    // Live expiry (0021): date, quantity and next date move together.
    const dated = items.map((i) => ({ ...i, expires_on: '2026-12-11', expiry_qty: 5, next_expires_on: '2027-03-12' }));
    expect(withLevels(dated, { surf: { stock: 10, reorder_level: 6, expires_on: '2027-03-12', expiry_qty: 10, next_expires_on: null } }).find((i) => i.shop_product_id === 'surf')).toMatchObject({
      stock: 10, expires_on: '2027-03-12', expiry_qty: 10, next_expires_on: null,
    });
    const next = withLevels(items, { surf: { stock: 2, reorder_level: 6 } });
    expect(next[0]!.stock).toBe(2);
    expect(next[1]).toBe(items[1]);
  });
});

describe('stock actions', () => {
  beforeEach(() => adjustStock.mockReset());

  it('receiveStock sends a positive delta, removeStock a negative one', async () => {
    adjustStock.mockResolvedValue({ stock: 23 });
    await receiveStock('surf', 10);
    expect(adjustStock).toHaveBeenLastCalledWith({ p_shop_product_id: 'surf', p_delta: 10, p_reason: 'Stock received' });
    await removeStock('surf', 2.5, 'damaged');
    expect(adjustStock).toHaveBeenLastCalledWith({ p_shop_product_id: 'surf', p_delta: -2.5, p_reason: 'damaged' });
  });

  it('refuses zero, negative and non-numeric quantities before any RPC', () => {
    expect(() => receiveStock('surf', 0)).toThrow(/more than zero/);
    expect(() => removeStock('surf', -1)).toThrow(/more than zero/);
    expect(() => receiveStock('surf', Number.NaN)).toThrow(/more than zero/);
    expect(adjustStock).not.toHaveBeenCalled();
  });
});

describe('lineTag: "expired" on a bill line (live fix 6)', () => {
  const today = '2026-12-12';
  const paneer = { stock: 37, reorder_level: 8, expires_on: '2026-12-10', expiry_qty: 37, next_expires_on: null };
  it('shown when the line needs more than the stock that is still good', () => {
    expect(lineTag(paneer, 1, today)).toBe('expired');
    const part = { ...paneer, expiry_qty: 34, next_expires_on: '2027-03-12' };
    expect(lineTag(part, 3, today)).toBeNull();
    expect(lineTag(part, 4, today)).toBe('expired');
    expect(lineTag({ ...paneer, stock: 4, expiry_qty: 4 }, 1, today)).toBe('4 left · expired');
  });
  it('not shown for good, undated or sold-out stock', () => {
    expect(lineTag({ stock: 37, reorder_level: 8 }, 99, today)).toBeNull();
    expect(lineTag({ ...paneer, expires_on: today }, 1, today)).toBeNull();
    expect(lineTag({ ...paneer, stock: 0, expiry_qty: 0 }, 1, today)).toBe('0 left');
    expect(lineTag(undefined, 1, today)).toBeNull();
  });
});
