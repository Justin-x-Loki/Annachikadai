// Distributor mode (0023): the owner's supply draft (lines, totals, low-stock suggestions, send).
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CatalogueItem } from '@shared/contracts/types.ts';

const placeSupplyOrder = vi.fn();
vi.mock('@/lib/supplyDb', () => ({
  placeSupplyOrder: (...a: unknown[]) => placeSupplyOrder(...a),
  getShopDistributor: vi.fn(),
  getPriceList: vi.fn(),
  getSupplyCredit: vi.fn(async () => ({ distributor_id: 'd1', credit_paise: 0, due_paise: 0 })),
}));

const { draftTotals, expiredQty, lineFor, lowStockAdds, mergeLines, useSupplyDraft } = await import('../supplyDraft.ts');

function item(id: string, over: Partial<CatalogueItem> = {}): CatalogueItem {
  return {
    shop_product_id: `sp-${id}`, product_id: `p-${id}`, name: id, brand: null, category: 'x', pack_size: 1, unit: 'pcs',
    is_loose: false, price_paise: 2000, mrp_paise: 2000, stock: 20, reorder_level: 5, ...over,
  };
}
const prices = new Map([['p-surf', 1700], ['p-maggi', 1200], ['p-sugar', 3800]]);

beforeEach(() => {
  placeSupplyOrder.mockReset();
  useSupplyDraft.setState({ lines: [], kind: 'restock', settle: 'swap', reason: 'damaged', prices, load: 'ready', sending: false, confirming: false });
});

describe('pure helpers', () => {
  it('lineFor takes the buying price from the price list (null when not sold), packs as pcs', () => {
    expect(lineFor(item('surf'), 10, prices, null)).toMatchObject({ qty: 10, unit: 'pcs', cost_paise: 1700, shop_price_paise: 2000 });
    expect(lineFor(item('soap'), 1, prices, null).cost_paise).toBeNull();
    expect(lineFor(item('sugar', { is_loose: true, unit: 'kg', pack_size: null }), 2.5, prices, null).unit).toBe('kg');
  });

  it('mergeLines adds to an item already in the draft', () => {
    const a = lineFor(item('surf'), 10, prices, null);
    const b = lineFor(item('maggi'), 5, prices, null);
    const merged = mergeLines([a], [lineFor(item('surf'), 2, prices, null), b]);
    expect(merged.map((l) => [l.name, l.qty])).toEqual([['surf', 12], ['maggi', 5]]);
  });

  it('draftTotals: total at buying price, selling value, lines not carried', () => {
    const t = draftTotals([lineFor(item('surf'), 10, prices, null), lineFor(item('soap'), 2, prices, null)]);
    expect(t).toEqual({ totalPaise: 17000, sellPaise: 24000, notCarried: 1 });
  });

  it('lowStockAdds brings items at or below the reorder level to twice it, skipping the draft', () => {
    const items = [item('surf', { stock: 3 }), item('maggi', { stock: 20 }), item('tea', { stock: -2 }), item('salt', { stock: 1 })];
    const adds = lowStockAdds(items, { 'sp-maggi': { stock: 4, reorder_level: 5 } }, new Set(['sp-salt']));
    expect(adds.map((a) => [a.item.name, a.qty])).toEqual([['maggi', 6], ['surf', 7], ['tea', 10]]);
  });

  it('expiredQty: the earliest batch only when its date has passed', () => {
    expect(expiredQty({ stock: 10, reorder_level: 5, expires_on: '2026-12-01', expiry_qty: 4 }, '2026-12-10')).toBe(4);
    expect(expiredQty({ stock: 10, reorder_level: 5, expires_on: '2026-12-20', expiry_qty: 4 }, '2026-12-10')).toBe(0);
    expect(expiredQty(undefined, '2026-12-10')).toBe(0);
  });
});

describe('store', () => {
  it('add keeps items the distributor sells and reports the rest', () => {
    const r = useSupplyDraft.getState().add([{ item: item('surf'), qty: 10 }, { item: item('soap'), qty: 1 }]);
    expect(r.notCarried).toEqual(['soap']);
    expect(useSupplyDraft.getState().lines.map((l) => l.name)).toEqual(['surf']);
  });

  it('a return line carries the chosen reason; switching kind starts a clean draft', () => {
    useSupplyDraft.getState().setKind('return');
    useSupplyDraft.getState().setReason('expired');
    useSupplyDraft.getState().add([{ item: item('maggi'), qty: 2 }]);
    expect(useSupplyDraft.getState().lines[0]!.reason).toBe('expired');
    useSupplyDraft.getState().toggleReason('sp-maggi');
    expect(useSupplyDraft.getState().lines[0]!.reason).toBe('damaged');
    useSupplyDraft.getState().setKind('restock');
    expect(useSupplyDraft.getState().lines).toEqual([]);
  });

  it('setQty to 0 removes the line', () => {
    useSupplyDraft.getState().add([{ item: item('surf'), qty: 1 }]);
    useSupplyDraft.getState().setQty('sp-surf', 0);
    expect(useSupplyDraft.getState().lines).toEqual([]);
  });

  it('send places the order with the reasons of a return, keeps the id on failure, clears on success', async () => {
    useSupplyDraft.getState().setKind('return');
    useSupplyDraft.getState().setSettle('credit');
    useSupplyDraft.getState().add([{ item: item('maggi'), qty: 2 }]);
    const id = useSupplyDraft.getState().clientOrderId;
    placeSupplyOrder.mockRejectedValueOnce(new Error('network'));
    await expect(useSupplyDraft.getState().send()).rejects.toThrow('network');
    expect(useSupplyDraft.getState().clientOrderId).toBe(id);
    expect(useSupplyDraft.getState().lines).toHaveLength(1);
    placeSupplyOrder.mockResolvedValueOnce({ order_ref: 'SO-00001' });
    await useSupplyDraft.getState().send();
    expect(placeSupplyOrder).toHaveBeenLastCalledWith({
      clientOrderId: id,
      kind: 'return',
      settle: 'credit',
      items: [{ shop_product_id: 'sp-maggi', qty: 2, reason: 'damaged' }],
    });
    expect(useSupplyDraft.getState().lines).toEqual([]);
    expect(useSupplyDraft.getState().clientOrderId).not.toBe(id);
  });

  it('send with an empty draft fails without calling the server', async () => {
    await expect(useSupplyDraft.getState().send()).rejects.toThrow();
    expect(placeSupplyOrder).not.toHaveBeenCalled();
  });
});
