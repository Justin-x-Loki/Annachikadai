import { describe, expect, it } from 'vitest';

import type { CatalogueItem } from '@shared/contracts/types.ts';

import type { DayBill } from '@/lib/billDay';
import {
  addCatalogueItem,
  bumpLine,
  draftChanged,
  draftFromBill,
  draftQty,
  draftToRpc,
  draftTotal,
  draftValid,
  removeLine,
  setLineQty,
} from '@/owner/billEdit';

const bill: DayBill = {
  id: 'b1',
  invoice_no: 12,
  bill_no: 1,
  status: 'paid',
  total_paise: 6000 + 9000,
  payment_mode: 'upi',
  created_at: '2026-12-13T06:00:00Z',
  paid_at: '2026-12-13T06:01:00Z',
  items: [
    { shop_product_id: 'rice', name: 'Rice', qty: 1.5, unit: 'kg', rate_paise: 4000, amount_paise: 6000 },
    { shop_product_id: 'oil', name: 'Oil 1 l', qty: 1, unit: 'pcs', rate_paise: 9000, amount_paise: 9000 },
  ],
};

const soap: CatalogueItem = {
  shop_product_id: 'soap',
  product_id: 'p-soap',
  name: 'Soap',
  brand: null,
  category: 'personal',
  pack_size: null,
  unit: 'pcs',
  is_loose: false,
  price_paise: 3500,
  mrp_paise: 4000,
  stock: 10,
  reorder_level: 2,
};

describe('bill edit draft', () => {
  it('starts from the bill as it is', () => {
    const d = draftFromBill(bill);
    expect(d.mode).toBe('upi');
    expect(d.lines.map((l) => [l.shop_product_id, l.qtyText])).toEqual([
      ['rice', '1.5'],
      ['oil', '1'],
    ]);
    expect(draftTotal(d)).toBe(15000);
    expect(draftChanged(bill, d)).toBe(false);
  });

  it('steps a quarter kg for loose goods and one pack for packs, never below one step', () => {
    let d = draftFromBill(bill);
    d = bumpLine(d, 'rice', 1);
    d = bumpLine(d, 'oil', -1);
    expect(d.lines[0]!.qtyText).toBe('1.75');
    expect(d.lines[1]!.qtyText).toBe('1');
    expect(draftTotal(d)).toBe(7000 + 9000);
    expect(draftChanged(bill, d)).toBe(true);
  });

  it('adds a new item at its price today, or one more of an item already there', () => {
    let d = addCatalogueItem(draftFromBill(bill), soap);
    expect(d.lines[2]).toMatchObject({ shop_product_id: 'soap', rate_paise: 3500, qtyText: '1' });
    d = addCatalogueItem(d, soap);
    expect(d.lines[2]!.qtyText).toBe('2');
  });

  it('rejects empty bills and bad quantities', () => {
    let d = draftFromBill(bill);
    d = setLineQty(d, 'rice', '0');
    expect(draftValid(d)).toBe(false);
    d = setLineQty(d, 'rice', '2.');
    expect(draftQty(d.lines[0]!)).toBe(2);
    expect(draftValid(d)).toBe(true);
    d = removeLine(removeLine(d, 'rice'), 'oil');
    expect(draftValid(d)).toBe(false);
  });

  it('sends lines and the payment mode (unpaid = null)', () => {
    const d = { ...draftFromBill(bill), mode: 'unpaid' as const };
    expect(draftToRpc(d)).toEqual({
      p_lines: [
        { shop_product_id: 'rice', qty: 1.5 },
        { shop_product_id: 'oil', qty: 1 },
      ],
      p_payment_mode: null,
    });
    expect(draftChanged(bill, d)).toBe(true);
  });
});
