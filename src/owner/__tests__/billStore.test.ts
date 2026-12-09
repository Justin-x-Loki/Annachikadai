import type { Intent } from '@shared/contracts/intents.ts';
import type { CatalogueItem, CustomerOrder, CustomerOrderItem } from '@shared/contracts/types.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { billToCloseFirst, lowestFreeBillNo } from '../applyIntents.ts';
import { clearBillScope, setBillScope, useBillStore } from '../billStore.ts';
import { useCloseFlow } from '../closeFlow.ts';
import { pickupBlocker, pickupOrderToBill } from '../pickup.ts';

const closeBillRpc = vi.hoisted(() => vi.fn());
const pickupRpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ closeBill: closeBillRpc, pickupOrder: pickupRpc }));

const oil: CatalogueItem = {
  shop_product_id: 'oil',
  product_id: 'p-oil',
  name: 'Oil 1 L',
  brand: null,
  category: 'x',
  pack_size: 1,
  unit: 'pcs',
  is_loose: false,
  price_paise: 14500,
  mrp_paise: 15000,
  stock: 5,
  reorder_level: 1,
};
const cat = new Map([['oil', oil]]);
const add = (qty: number): Intent => ({
  type: 'add_items',
  items: [{ shop_product_id: 'oil', qty, unit: 'pcs', spoken: 'oil', confidence: 0.9 }],
});

beforeEach(() => {
  useBillStore.setState({ bills: {}, active: null, history: [] });
  closeBillRpc.mockReset();
  pickupRpc.mockReset();
});

describe('billStore', () => {
  it('undo restores the state before the last batch', () => {
    const s = useBillStore.getState();
    s.applyIntents([add(1)], cat);
    s.applyIntents([add(2)], cat);
    expect(useBillStore.getState().bills[1]!.lines[0]!.qty).toBe(3);
    useBillStore.getState().undo();
    expect(useBillStore.getState().bills[1]!.lines[0]!.qty).toBe(1);
    useBillStore.getState().undo();
    expect(useBillStore.getState().bills[1]).toBeUndefined();
    expect(useBillStore.getState().active).toBeNull();
  });

  it('records no history for a batch that changes nothing', () => {
    useBillStore.getState().applyIntents([{ type: 'close_bill' }], cat);
    expect(useBillStore.getState().history).toHaveLength(0);
  });

  it('cancelBill is undoable', () => {
    useBillStore.getState().applyIntents([add(1)], cat);
    useBillStore.getState().cancelBill(1);
    expect(useBillStore.getState().bills[1]).toBeUndefined();
    useBillStore.getState().undo();
    expect(useBillStore.getState().bills[1]).toBeDefined();
  });

  const order = {
    id: 'order-1',
    order_code: '4821',
    items: [
      { shop_product_id: 'oil', name: 'Oil 1 L', qty: 2, unit: 'pcs', rate_paise: 14500, amount_paise: 29000 },
    ] as unknown as CustomerOrderItem[],
  } as unknown as CustomerOrder & { items: CustomerOrderItem[] };

  it('loadOrderIntoNewBill uses the lowest free bill and throws when 5 are open', () => {
    useBillStore.getState().applyIntents([add(1)], cat); // Bill 1
    const n = useBillStore.getState().loadOrderIntoNewBill(order);
    expect(n).toBe(2);
    expect(useBillStore.getState().active).toBe(2);
    expect(useBillStore.getState().bills[2]).toMatchObject({ order_id: 'order-1' });
    for (const bn of [3, 4, 5] as const) {
      useBillStore.getState().applyIntents([{ type: 'switch_bill', bill_no: bn }, add(1)], cat);
    }
    expect(() => useBillStore.getState().loadOrderIntoNewBill({ ...order, id: 'order-2' })).toThrow(/5 bills/);
  });

  it('closeBill sends the RPC args and removes the bill on success only', async () => {
    useBillStore.getState().applyIntents([add(2)], cat);
    const bill = useBillStore.getState().bills[1]!;
    closeBillRpc.mockRejectedValueOnce(new Error('offline'));
    await expect(useBillStore.getState().closeBill(1)).rejects.toThrow('offline');
    expect(useBillStore.getState().bills[1]).toBeDefined();

    closeBillRpc.mockResolvedValueOnce({ bill_id: 'b' });
    await useBillStore.getState().closeBill(1);
    expect(closeBillRpc).toHaveBeenLastCalledWith({
      p_client_bill_id: bill.client_bill_id,
      p_bill_no: 1,
      p_lines: [{ shop_product_id: 'oil', qty: 2 }],
      p_order_id: null,
    });
    expect(useBillStore.getState().bills[1]).toBeUndefined();
    expect(useBillStore.getState().history).toHaveLength(0);
  });
});

describe('billStore: free slots, pickup and scoping (audit 3.3)', () => {
  const order = (id: string, code: string) =>
    ({
      id,
      order_code: code,
      items: [{ shop_product_id: 'oil', name: 'Oil 1 L', qty: 2, unit: 'pcs', rate_paise: 14500, amount_paise: 29000 }],
    }) as unknown as CustomerOrder & { items: CustomerOrderItem[] };

  it('treats a bill with zero lines as free and reuses it', () => {
    const s = useBillStore.getState();
    // "Bill 1" … "Bill 5" named but never filled.
    for (const n of [1, 2, 3, 4, 5] as const) s.applyIntents([{ type: 'switch_bill', bill_no: n }], cat);
    expect(lowestFreeBillNo(useBillStore.getState())).toBe(1);
    const n = useBillStore.getState().loadOrderIntoNewBill(order('o1', '4821'));
    expect(n).toBe(1);
    expect(useBillStore.getState().bills[1]).toMatchObject({ order_id: 'o1' });
    expect(useBillStore.getState().bills[1]!.lines).toHaveLength(1);
  });

  it('skips bills with lines and takes the first empty one', () => {
    const s = useBillStore.getState();
    s.applyIntents([{ type: 'switch_bill', bill_no: 1 }, add(1)], cat);
    s.applyIntents([{ type: 'switch_bill', bill_no: 2 }], cat);
    s.applyIntents([{ type: 'switch_bill', bill_no: 3 }, add(1)], cat);
    expect(useBillStore.getState().loadOrderIntoNewBill(order('o1', '4821'))).toBe(2);
  });

  it('refuses an order that is already on an open bill', () => {
    useBillStore.getState().loadOrderIntoNewBill(order('o1', '4821'));
    expect(() => useBillStore.getState().loadOrderIntoNewBill(order('o1', '4821'))).toThrow(/already on Bill 1/);
    expect(Object.keys(useBillStore.getState().bills)).toHaveLength(1);
  });

  it('names the bill to close when all five have lines', () => {
    for (const n of [1, 2, 3, 4, 5] as const) {
      useBillStore.getState().applyIntents([{ type: 'switch_bill', bill_no: n }, add(1)], cat);
    }
    // Make Bill 3 the oldest.
    useBillStore.setState((st) => ({
      bills: { ...st.bills, 3: { ...st.bills[3]!, opened_at: '2020-01-01T00:00:00.000Z' } },
    }));
    const st = useBillStore.getState();
    expect(billToCloseFirst(st)).toBe(3);
    expect(pickupBlocker(st, '4821')).toMatch(/Close or cancel Bill 3 first/);
    expect(() => st.loadOrderIntoNewBill(order('o9', '4821'))).toThrow(/Bill 3 first/);
  });

  it('pickupBlocker flags a known order before any RPC', () => {
    useBillStore.getState().loadOrderIntoNewBill(order('o1', '4821'));
    const st = useBillStore.getState();
    expect(pickupBlocker(st, '4821', 'o1')).toBe('Order 4821 is already on Bill 1');
    expect(pickupBlocker(st, '1111', 'o2')).toBeNull();
    expect(pickupBlocker(st, '1111')).toBeNull();
  });

  it('pickupOrderToBill does not call the RPC when no bill is free', async () => {
    for (const n of [1, 2, 3, 4, 5] as const) {
      useBillStore.getState().applyIntents([{ type: 'switch_bill', bill_no: n }, add(1)], cat);
    }
    await expect(pickupOrderToBill('4821')).rejects.toThrow(/All 5 bills are in use/);
    expect(pickupRpc).not.toHaveBeenCalled();
    useBillStore.getState().cancelBill(2);
    pickupRpc.mockResolvedValueOnce(order('o1', '4821'));
    await expect(pickupOrderToBill('4821')).resolves.toMatchObject({ billNo: 2 });
    expect(pickupRpc).toHaveBeenCalledWith({ p_code: '4821' });
  });

  it('clearAll drops every bill and the undo stack', () => {
    useBillStore.getState().applyIntents([add(1)], cat);
    useBillStore.getState().applyIntents([{ type: 'switch_bill', bill_no: 2 }, add(1)], cat);
    useBillStore.getState().clearAll();
    expect(useBillStore.getState()).toMatchObject({ bills: {}, active: null, history: [] });
  });

  it('keeps bills per shop and user, and forgets them on sign-out', () => {
    setBillScope('shop-a', 'user-1');
    useBillStore.getState().applyIntents([add(1)], cat);
    expect(useBillStore.getState().bills[1]).toBeDefined();

    setBillScope('shop-b', 'user-2');
    expect(useBillStore.getState().bills).toEqual({});
    useBillStore.getState().applyIntents([{ type: 'switch_bill', bill_no: 4 }, add(3)], cat);

    setBillScope('shop-a', 'user-1'); // back: shop A's bill is restored, shop B's is not visible
    expect(Object.keys(useBillStore.getState().bills)).toEqual(['1']);

    setBillScope('shop-a', 'user-9'); // same shop, another login
    expect(useBillStore.getState().bills).toEqual({});

    setBillScope('shop-b', 'user-2');
    expect(useBillStore.getState().bills[4]!.lines[0]!.qty).toBe(3);
    clearBillScope(); // sign-out
    expect(useBillStore.getState().bills).toEqual({});
    setBillScope('shop-b', 'user-2');
    expect(useBillStore.getState().bills).toEqual({});

    setBillScope(null, null);
    useBillStore.getState().applyIntents([add(1)], cat); // unscoped: memory only
    setBillScope('shop-a', 'user-1');
    expect(Object.keys(useBillStore.getState().bills)).toEqual(['1']);
    expect(useBillStore.getState().bills[1]!.lines[0]!.qty).toBe(1);
    clearBillScope();
  });

  it('sign-out or a shop switch during a voice close countdown cancels it (review regression)', async () => {
    vi.useFakeTimers();
    try {
      setBillScope('shop-a', 'user-1');
      useBillStore.getState().applyIntents([add(1)], cat);
      const bill = useBillStore.getState().bills[1]!;
      const close = vi.fn(() => useBillStore.getState().closeBill(1));
      useCloseFlow.getState().open({ bill, shop: { id: 'shop-a', name: 'A', upi_vpa: 'a@upi' }, close, voice: true });
      clearBillScope(); // sign-out mid-countdown
      setBillScope('shop-b', 'user-2');
      useBillStore.getState().applyIntents([add(2)], cat); // the next owner's Bill 1
      await vi.advanceTimersByTimeAsync(10_000);
      expect(close).not.toHaveBeenCalled();
      expect(useCloseFlow.getState().phase).toBeNull();
      expect(useBillStore.getState().bills[1]!.lines[0]!.qty).toBe(2);
    } finally {
      clearBillScope();
      vi.useRealTimers();
    }
  });
});
