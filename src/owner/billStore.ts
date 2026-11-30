// Owner bill store: zustand + persist (localStorage). Implemented by task 2B.
// Open bills survive a page refresh; the undo stack holds one snapshot per applied batch.
import type { Intent } from '@shared/contracts/intents.ts';
import type { RpcReturns } from '@shared/contracts/rpc.ts';
import type {
  BillLine,
  BillNo,
  CatalogueItem,
  CustomerOrder,
  CustomerOrderItem,
  OpenBill,
} from '@shared/contracts/types.ts';
import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';

import { closeBill as closeBillRpc } from '@/lib/db.ts';

import {
  applyIntents as reduce,
  EMPTY_BILLS,
  lowestFreeBillNo,
  newBill,
  openBillNos,
  replaceLineProduct,
  type ApplyResult,
  type BillsState,
  type CatalogueIndex,
} from './applyIntents.ts';

export interface BillStore extends BillsState {
  /** Undo stack: one entry per applied intent batch. */
  history: BillsState[];
  applyIntents(intents: readonly Intent[], catalogue: CatalogueIndex): ApplyResult;
  undo(): void;
  setActive(billNo: BillNo): void;
  /** Pickup by order code: opens the lowest free bill number with the order's lines. */
  loadOrderIntoNewBill(order: CustomerOrder & { items: CustomerOrderItem[] }): BillNo;
  /** Calls rpc close_bill (idempotent on client_bill_id) and removes the bill on success. */
  closeBill(billNo: BillNo): Promise<RpcReturns<'close_bill'>>;
  cancelBill(billNo: BillNo): void;
  /** Choice-chip tap: swap a line's product, keep qty, clear the "?". */
  replaceLine(billNo: BillNo, lineId: string, item: CatalogueItem): void;
}

const MAX_HISTORY = 30;

export function newUuid(): string {
  return globalThis.crypto.randomUUID();
}

const memory = new Map<string, string>();
const memoryStorage: StateStorage = {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, v) => void memory.set(k, v),
  removeItem: (k) => void memory.delete(k),
};

function storage(): StateStorage {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* blocked storage: fall through */
  }
  return memoryStorage;
}

const snapshot = (s: BillsState): BillsState => ({ bills: s.bills, active: s.active });
const same = (a: BillsState, b: BillsState) => a.active === b.active && JSON.stringify(a.bills) === JSON.stringify(b.bills);
const pushHistory = (history: BillsState[], prev: BillsState) => [...history, snapshot(prev)].slice(-MAX_HISTORY);

export const useBillStore = create<BillStore>()(
  persist(
    (set, get) => ({
      ...EMPTY_BILLS,
      history: [],

      applyIntents(intents, catalogue) {
        const prev = snapshot(get());
        const result = reduce(prev, intents, catalogue, newUuid);
        if (!same(prev, result.state)) {
          set((s) => ({ ...result.state, history: pushHistory(s.history, prev) }));
        }
        return result;
      },

      undo() {
        const { history } = get();
        const last = history[history.length - 1];
        if (!last) return;
        set({ bills: last.bills, active: last.active, history: history.slice(0, -1) });
      },

      setActive(billNo) {
        const s = get();
        if (!s.bills[billNo]) return;
        set({ active: billNo });
      },

      loadOrderIntoNewBill(order) {
        const prev = snapshot(get());
        const n = lowestFreeBillNo(prev);
        if (n === null) throw new Error('All 5 bills are open. Close or cancel one before picking up this order.');
        const lines: BillLine[] = order.items.map((it) => ({
          line_id: newUuid(),
          shop_product_id: it.shop_product_id,
          name: it.name,
          qty: it.qty,
          unit: it.unit,
          rate_paise: it.rate_paise,
          amount_paise: it.amount_paise,
          confidence: 1,
          uncertain: false,
        }));
        const bill: OpenBill = { ...newBill(n, newUuid, order.id), lines };
        set((s) => ({
          bills: { ...s.bills, [n]: bill },
          active: n,
          history: pushHistory(s.history, prev),
        }));
        return n;
      },

      async closeBill(billNo) {
        const bill = get().bills[billNo];
        if (!bill) throw new Error(`Bill ${billNo} is not open`);
        const result = await closeBillRpc({
          p_client_bill_id: bill.client_bill_id,
          p_bill_no: bill.bill_no,
          p_lines: bill.lines.map((l) => ({ shop_product_id: l.shop_product_id, qty: l.qty })),
          p_order_id: bill.order_id,
        });
        set((s) => {
          const bills = { ...s.bills };
          delete bills[billNo];
          const active = s.active === billNo ? (openBillNos({ bills, active: null })[0] ?? null) : s.active;
          // A closed bill must not come back through undo.
          return { bills, active, history: [] };
        });
        return result;
      },

      cancelBill(billNo) {
        const prev = snapshot(get());
        if (!prev.bills[billNo]) return;
        const result = reduce(prev, [{ type: 'cancel_bill', bill_no: billNo }], new Map(), newUuid);
        set((s) => ({ ...result.state, history: pushHistory(s.history, prev) }));
      },

      replaceLine(billNo, lineId, item) {
        const prev = snapshot(get());
        const next = replaceLineProduct(prev, billNo, lineId, item);
        if (same(prev, next)) return;
        set((s) => ({ ...next, history: pushHistory(s.history, prev) }));
      },
    }),
    {
      name: 'annachikadai.owner.bills.v1',
      version: 1,
      storage: createJSONStorage(storage),
      partialize: (s) => ({ bills: s.bills, active: s.active, history: s.history }),
    },
  ),
);

/** Selector hooks (usable by 2E and the counter). */
export const useActiveBillNo = () => useBillStore((s) => s.active);
export const useActiveBill = () => useBillStore((s) => (s.active ? (s.bills[s.active] ?? null) : null));
export const useBills = () => useBillStore((s) => s.bills);
