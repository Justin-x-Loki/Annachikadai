// Bill box, Purchases view (distributor mode, 0023): supply orders paid on the chosen India day,
// credit returns delivered on it, and what is delivered but not paid yet.
import type { SupplyOrder, Uuid } from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { getPurchasesForDay, getSupplyCredit } from '@/lib/supplyDb';

export interface PurchasesState {
  shopId: Uuid | null;
  paid: SupplyOrder[];
  credits: SupplyOrder[];
  duePaise: number;
  loadedDay: string | null;
  loading: boolean;
  error: string | null;
  load(shopId: Uuid | null, day: string): Promise<void>;
}

let seq = 0;

export const usePurchases = create<PurchasesState>((set, get) => ({
  shopId: null,
  paid: [],
  credits: [],
  duePaise: 0,
  loadedDay: null,
  loading: false,
  error: null,
  async load(shopId, day) {
    if (!shopId) return set({ shopId: null, paid: [], credits: [], loadedDay: null, loading: false, error: null });
    if (shopId !== get().shopId) set({ shopId, paid: [], credits: [], loadedDay: null });
    const mine = ++seq;
    set({ loading: true, error: null });
    try {
      const [{ paid, credits }, money] = await Promise.all([
        getPurchasesForDay(shopId, day),
        getSupplyCredit().catch(() => ({ due_paise: 0 })),
      ]);
      if (mine === seq) set({ paid, credits, duePaise: money.due_paise ?? 0, loadedDay: day, loading: false });
    } catch (e) {
      if (mine === seq) set({ loading: false, error: e instanceof Error ? e.message : String(e) });
    }
  },
}));
