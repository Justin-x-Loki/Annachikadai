// Customer cart: zustand + persist (localStorage on web, AsyncStorage on native). Prices shown here are the shop's
// rates for display only; place_order re-prices from the DB.
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import type { Intent } from '@shared/contracts/intents.ts';
import type { RpcReturns } from '@shared/contracts/rpc.ts';
import type { BillLine, CatalogueItem, Uuid } from '@shared/contracts/types.ts';

import { placeOrder as placeOrderRpc } from '@/lib/db';
import { requireAppStorage } from '@/lib/storage';
import { lineQty, lineUnit } from '@/lib/lineQty';

export interface CartStore {
  shopId: Uuid | null;
  lines: BillLine[];
  /** Switching shops clears the cart. */
  setShop(shopId: Uuid): void;
  add(item: CatalogueItem, qty: number): void;
  remove(shopProductId: Uuid | 'last'): void;
  setQty(shopProductId: Uuid, qty: number): void;
  clear(): void;
  applyIntents(intents: readonly Intent[], catalogue: ReadonlyMap<Uuid, CatalogueItem>): void;
  totalPaise(): number;
  /** Calls rpc place_order; clears the cart on success. */
  placeOrder(): Promise<RpcReturns<'place_order'>>;
}

let lineCounter = 0;
const newLineId = () => `cl-${Date.now().toString(36)}-${(lineCounter++).toString(36)}`;

/** Rounds to 3 decimals (matches numeric(12,3)) to avoid float noise like 0.30000000000000004. */
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const amount = (rate: number, qty: number) => Math.round(rate * qty);

export function lineFor(item: CatalogueItem, qty: number): BillLine {
  const q = q3(qty);
  return {
    line_id: newLineId(),
    shop_product_id: item.shop_product_id,
    name: item.name,
    qty: q,
    unit: lineUnit(item),
    rate_paise: item.price_paise,
    amount_paise: amount(item.price_paise, q),
    confidence: 1,
    uncertain: false,
  };
}

/** Pure cart reducers, exported for unit tests. */
export function addToLines(lines: BillLine[], item: CatalogueItem, qty: number): BillLine[] {
  if (!(qty > 0)) return lines;
  const existing = lines.find((l) => l.shop_product_id === item.shop_product_id);
  if (!existing) return [...lines, lineFor(item, qty)];
  return lines.map((l) => {
    if (l !== existing) return l;
    const nq = q3(l.qty + qty);
    return { ...l, qty: nq, rate_paise: item.price_paise, amount_paise: amount(item.price_paise, nq) };
  });
}

export function removeFromLines(lines: BillLine[], id: Uuid | 'last'): BillLine[] {
  if (id === 'last') return lines.slice(0, -1);
  return lines.filter((l) => l.shop_product_id !== id);
}

export function setQtyInLines(lines: BillLine[], id: Uuid, qty: number): BillLine[] {
  if (!(qty > 0)) return removeFromLines(lines, id);
  const nq = q3(qty);
  return lines.map((l) =>
    l.shop_product_id === id ? { ...l, qty: nq, amount_paise: amount(l.rate_paise, nq) } : l,
  );
}

export function applyIntentsToLines(
  lines: BillLine[],
  intents: readonly Intent[],
  catalogue: ReadonlyMap<Uuid, CatalogueItem>,
): BillLine[] {
  let out = lines;
  for (const intent of intents) {
    if (intent.type === 'add_items') {
      for (const it of intent.items) {
        const item = catalogue.get(it.shop_product_id);
        if (item) out = addToLines(out, item, lineQty(it, item));
      }
    } else if (intent.type === 'remove_item') {
      out = removeFromLines(out, intent.target);
    } else if (intent.type === 'set_qty') {
      if (out.some((l) => l.shop_product_id === intent.shop_product_id)) {
        out = setQtyInLines(out, intent.shop_product_id, intent.qty);
      } else {
        const item = catalogue.get(intent.shop_product_id);
        if (item) out = addToLines(out, item, intent.qty);
      }
    }
  }
  return out;
}

export const totalOf = (lines: readonly BillLine[]) => lines.reduce((s, l) => s + l.amount_paise, 0);

export const useCart = create<CartStore>()(
  persist(
    (set, get) => ({
      shopId: null,
      lines: [],
      setShop: (shopId) => {
        if (get().shopId !== shopId) set({ shopId, lines: [] });
      },
      add: (item, qty) => set((s) => ({ lines: addToLines(s.lines, item, qty) })),
      remove: (id) => set((s) => ({ lines: removeFromLines(s.lines, id) })),
      setQty: (id, qty) => set((s) => ({ lines: setQtyInLines(s.lines, id, qty) })),
      clear: () => set({ lines: [] }),
      applyIntents: (intents, catalogue) =>
        set((s) => ({ lines: applyIntentsToLines(s.lines, intents, catalogue) })),
      totalPaise: () => totalOf(get().lines),
      placeOrder: async () => {
        const { shopId, lines } = get();
        if (!shopId || lines.length === 0) throw new Error('Your cart is empty');
        const res = await placeOrderRpc({
          p_shop_id: shopId,
          p_items: lines.map((l) => ({ shop_product_id: l.shop_product_id, qty: l.qty })),
        });
        set({ lines: [] });
        return res;
      },
    }),
    {
      name: 'annachikadai-cart',
      storage: createJSONStorage(requireAppStorage),
      partialize: (s) => ({ shopId: s.shopId, lines: s.lines }),
    },
  ),
);
