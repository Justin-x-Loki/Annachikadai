// Distributor mode (0023): pure supply helpers shared by the owner and distributor screens.
import { describe, expect, it } from 'vitest';

import type { SupplyOrder } from '@shared/contracts/types.ts';

import {
  amountDue,
  canCancel,
  canPay,
  distributorActions,
  etaChoices,
  etaDayOffset,
  isLate,
  istIso,
  istTime,
  marginPct,
  mergeSupplyOrder,
  orderRef,
  purchaseSummary,
  toSupplyOrder,
  type SupplyOrderRow,
} from '../supply.ts';

function row(over: Partial<SupplyOrderRow> = {}): SupplyOrderRow {
  return {
    id: 'o1', order_no: 42, order_ref: 'SO-00042', shop_id: 's1', distributor_id: 'd1', kind: 'restock', settle: null,
    status: 'placed', eta: null, total_paise: 10000, pay_status: 'unpaid', payment_mode: null, credit_used_paise: 0,
    paid_at: null, note: null, reject_reason: null, created_at: '2026-12-13T05:00:00Z', accepted_at: null,
    dispatched_at: null, delivered_at: null, closed_at: null, ...over,
  };
}
const order = (over: Partial<SupplyOrderRow> = {}): SupplyOrder => toSupplyOrder(row(over));

describe('orders', () => {
  it('orderRef pads to five digits', () => {
    expect(orderRef(42)).toBe('SO-00042');
    expect(orderRef(123456)).toBe('SO-123456');
  });

  it('toSupplyOrder maps embedded items (numeric strings too) and sorts them by name', () => {
    const o = toSupplyOrder(row({
      order_no: '7',
      supply_order_items: [
        { id: 'i2', shop_product_id: 'sp2', product_id: 'p2', name: 'Surf', qty: '10.000', unit: 'pcs', unit_cost_paise: 5000, mrp_paise: 6000, amount_paise: 50000, reason: null },
        { id: 'i1', shop_product_id: 'sp1', product_id: 'p1', name: 'Maggi', qty: 5, unit: 'pcs', unit_cost_paise: 1200, mrp_paise: 1400, amount_paise: 6000, reason: 'expired' },
      ],
    }));
    expect(o.order_no).toBe(7);
    expect(o.items.map((i) => [i.name, i.qty, i.reason])).toEqual([['Maggi', 5, 'expired'], ['Surf', 10, null]]);
  });

  it('mergeSupplyOrder keeps the old lines when a Realtime row has none, newest first', () => {
    const withItems = toSupplyOrder(row({ items: [{ id: 'i', shop_product_id: 'sp', product_id: 'p', name: 'X', qty: 1, unit: 'pcs', unit_cost_paise: 1, mrp_paise: 1, amount_paise: 1, reason: null }] }));
    const live = order({ status: 'accepted', eta: '2026-12-13T12:30:00Z' });
    const other = order({ id: 'o2', order_no: 43 });
    const merged = mergeSupplyOrder([withItems], live);
    expect(merged[0]!.status).toBe('accepted');
    expect(merged[0]!.items).toHaveLength(1);
    expect(mergeSupplyOrder(merged, other).map((o) => o.order_no)).toEqual([43, 42]);
  });

  it('distributor actions follow the status', () => {
    expect(distributorActions(order())).toEqual(['accept', 'reject']);
    expect(distributorActions(order({ status: 'accepted' }))).toEqual(['dispatch', 'eta', 'reject']);
    expect(distributorActions(order({ status: 'accepted', pay_status: 'paid' }))).toEqual(['dispatch', 'eta']);
    expect(distributorActions(order({ status: 'dispatched' }))).toEqual(['deliver', 'eta']);
    expect(distributorActions(order({ status: 'delivered' }))).toEqual([]);
  });

  it('the owner pays a restock once accepted, and cancels only a new order', () => {
    expect(canPay(order())).toBe(false);
    expect(canPay(order({ status: 'accepted' }))).toBe(true);
    expect(canPay(order({ status: 'delivered', pay_status: 'paid' }))).toBe(false);
    expect(canPay(order({ status: 'delivered', kind: 'return', settle: 'credit', pay_status: 'none' }))).toBe(false);
    expect(canCancel(order())).toBe(true);
    expect(canCancel(order({ status: 'accepted' }))).toBe(false);
  });

  it('amountDue uses credit up to the total', () => {
    expect(amountDue(10000, 2500)).toEqual({ credit: 2500, due: 7500 });
    expect(amountDue(10000, 50000)).toEqual({ credit: 10000, due: 0 });
    expect(amountDue(10000, -5)).toEqual({ credit: 0, due: 10000 });
  });

  it('marginPct', () => {
    expect(marginPct(2000, 1700)).toBe(15);
    expect(marginPct(0, 100)).toBeNull();
  });
});

describe('ETA', () => {
  // 2026-12-13 10:00 IST = 04:30 UTC.
  const morning = new Date('2026-12-13T04:30:00Z');
  // 2026-12-13 17:30 IST.
  const evening = new Date('2026-12-13T12:00:00Z');

  it('istIso is IST wall-clock time', () => {
    expect(istIso('2026-12-13', 18)).toBe('2026-12-13T12:30:00.000Z');
    expect(istTime('2026-12-13T12:30:00.000Z')).toBe('6:00 pm');
    expect(istTime('2026-12-14T04:30:00.000Z')).toBe('10:00 am');
  });

  it('offers "today 6 pm" only before 5 pm IST', () => {
    expect(etaChoices(morning).map((c) => c.key)).toEqual(['today6', 'tomorrow10', 'tomorrow6', 'in2']);
    expect(etaChoices(evening).map((c) => c.key)).toEqual(['tomorrow10', 'tomorrow6', 'in2']);
    expect(etaChoices(morning)[1]!.iso).toBe('2026-12-14T04:30:00.000Z');
  });

  it('etaDayOffset counts IST days', () => {
    expect(etaDayOffset('2026-12-13T12:30:00.000Z', morning)).toBe(0);
    expect(etaDayOffset('2026-12-13T19:00:00.000Z', morning)).toBe(1); // 00:30 IST on the 14th
    expect(etaDayOffset('2026-12-15T04:30:00.000Z', morning)).toBe(2);
  });

  it('isLate: an ETA in the past before delivery', () => {
    expect(isLate(order({ status: 'dispatched', eta: '2026-12-13T04:00:00Z' }), morning)).toBe(true);
    expect(isLate(order({ status: 'delivered', eta: '2026-12-13T04:00:00Z' }), morning)).toBe(false);
    expect(isLate(order({ status: 'accepted', eta: '2026-12-13T12:30:00Z' }), morning)).toBe(false);
  });
});

describe('purchaseSummary', () => {
  it('money paid after credit, split by mode, plus credit received', () => {
    const s = purchaseSummary(
      [
        order({ status: 'delivered', pay_status: 'paid', payment_mode: 'upi', paid_at: 'x', total_paise: 10000, credit_used_paise: 2000 }),
        order({ id: 'o2', status: 'accepted', pay_status: 'paid', payment_mode: 'cash', paid_at: 'x', total_paise: 5000 }),
        order({ id: 'o3', status: 'delivered', pay_status: 'paid', payment_mode: 'credit_note', paid_at: 'x', total_paise: 3000, credit_used_paise: 3000 }),
      ],
      [order({ id: 'o4', kind: 'return', settle: 'credit', status: 'delivered', pay_status: 'none', total_paise: 4000 })],
    );
    expect(s).toEqual({ paidPaise: 13000, count: 3, byMode: { cash: 5000, upi: 8000 }, creditUsedPaise: 5000, creditReceivedPaise: 4000 });
  });
});
