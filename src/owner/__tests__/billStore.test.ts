import type { Intent } from '@shared/contracts/intents.ts';
import type { CatalogueItem, CustomerOrder, CustomerOrderItem } from '@shared/contracts/types.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useBillStore } from '../billStore.ts';

const closeBillRpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ closeBill: closeBillRpc }));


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
    expect(() => useBillStore.getState().loadOrderIntoNewBill(order)).toThrow(/5 bills/);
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
