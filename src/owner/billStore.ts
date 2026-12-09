// Owner bill store: zustand + persist (localStorage on web, AsyncStorage on native). Task 2B.
// Open bills survive a page refresh or app restart; the undo stack holds one snapshot per applied batch.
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
import { appStorage } from '@/lib/storage';

import {
  applyIntents as reduce,
  billForOrder,
  EMPTY_BILLS,
  lowestFreeBillNo,
  noFreeBillMessage,
  newBill,
  openBillNos,
  replaceLineProduct,
  type ApplyResult,
  type BillsState,
  type CatalogueIndex,
} from './applyIntents.ts';
import { useCloseFlow } from './closeFlow.ts';

export interface BillStore extends BillsState {
  /** Undo stack: one entry per applied intent batch. */
  history: BillsState[];
  applyIntents(intents: readonly Intent[], catalogue: CatalogueIndex): ApplyResult;
  undo(): void;
  setActive(billNo: BillNo): void;
  /** Pickup by order code: loads the order into the lowest free (unused or empty) bill.
   *  Throws when the order is already on an open bill or no bill is free. */
  loadOrderIntoNewBill(order: CustomerOrder & { items: CustomerOrderItem[] }): BillNo;
  /** Calls rpc close_bill (idempotent on client_bill_id) and removes the bill on success. */
  closeBill(billNo: BillNo): Promise<RpcReturns<'close_bill'>>;
  cancelBill(billNo: BillNo): void;
  /** Choice-chip tap: swap a line's product, keep qty, clear the "?". */
  replaceLine(billNo: BillNo, lineId: string, item: CatalogueItem): void;
  /** Rehearsal reset: drops every open bill and the undo stack. */
  clearAll(): void;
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
  // localStorage on web (null when missing or blocked: fall back to memory), AsyncStorage on native.
  return appStorage() ?? memoryStorage;
}

// Open bills are persisted per shop and user (audit 3.3): bills from another demo shop or an earlier
// login must never show up, and they cannot be closed there anyway. With no scope (signed out)
// nothing is read or written.
export const BILLS_KEY = 'annachikadai.owner.bills.v2';
const LEGACY_KEYS = ['annachikadai.owner.bills.v1'];
let scope: string | null = null;

export function billsStorageKey(shopId: string, userId: string): string {
  return `${BILLS_KEY}:${shopId}:${userId}`;
}

const scopedStorage: StateStorage = {
  getItem: () => (scope === null ? null : storage().getItem(scope)),
  setItem: (_name, value) => {
    if (scope !== null) void storage().setItem(scope, value);
  },
  removeItem: () => {
    if (scope !== null) void storage().removeItem(scope);
  },
};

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
        const already = billForOrder(prev, order.id);
        if (already !== null) throw new Error(`Order ${order.order_code} is already on Bill ${already}`);
        const n = lowestFreeBillNo(prev);
        if (n === null) throw new Error(noFreeBillMessage(prev));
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

      clearAll() {
        set({ ...EMPTY_BILLS, history: [] });
      },
    }),
    {
      name: BILLS_KEY,
      version: 2,
      storage: createJSONStorage(() => scopedStorage),
      partialize: (s) => ({ bills: s.bills, active: s.active, history: s.history }),
    },
  ),
);

/**
 * Points the store at one owner's bills. Call when the session becomes ready (shop + user known)
 * and with nulls when it ends. Switching scope never carries bills across.
 */
export function setBillScope(shopId: string | null, userId: string | null): void {
  const next = shopId && userId ? billsStorageKey(shopId, userId) : null;
  if (next === scope) return;
  // A close sheet (and its countdown) belongs to the old owner's bills: never let it fire on the new ones.
  useCloseFlow.getState().dismiss();
  scope = null; // writes are off while the in-memory state is reset
  useBillStore.setState({ ...EMPTY_BILLS, history: [] });
  for (const k of LEGACY_KEYS) void storage().removeItem(k);
  scope = next;
  if (scope !== null) void useBillStore.persist.rehydrate();
}

/** Sign-out: forget this owner's open bills, in memory and in storage. */
export function clearBillScope(): void {
  useCloseFlow.getState().dismiss();
  if (scope !== null) void storage().removeItem(scope);
  scope = null;
  useBillStore.setState({ ...EMPTY_BILLS, history: [] });
}

/** Selector hooks (usable by 2E and the counter). */
export const useActiveBillNo = () => useBillStore((s) => s.active);
export const useActiveBill = () => useBillStore((s) => (s.active ? (s.bills[s.active] ?? null) : null));
export const useBills = () => useBillStore((s) => s.bills);
