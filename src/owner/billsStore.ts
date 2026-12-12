// The owner's Bills tab: the chosen India calendar day (today by default) and its closed bills.
// Reloads when the close sheet reports a closed or paid bill while today is showing.
import type { Uuid } from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { type DayBill, istTodayYmd } from '@/lib/billDay';
import { getBillsForDay } from '@/lib/db';

import { useCloseFlow } from './closeFlow';

export interface BillsState {
  shopId: Uuid | null;
  day: string;
  bills: DayBill[];
  /** The day the shown bills belong to (null before the first load). */
  loadedDay: string | null;
  loading: boolean;
  error: string | null;
  setDay(day: string): void;
  load(shopId: Uuid | null): Promise<void>;
}

let seq = 0;

export const useBills = create<BillsState>((set, get) => ({
  shopId: null,
  day: istTodayYmd(),
  bills: [],
  loadedDay: null,
  loading: false,
  error: null,
  setDay(day) {
    if (day === get().day) return;
    set({ day });
    void get().load(get().shopId);
  },
  async load(shopId) {
    if (!shopId)
      return set({ shopId: null, bills: [], loadedDay: null, loading: false, error: null });
    if (shopId !== get().shopId) set({ shopId, bills: [], loadedDay: null });
    const day = get().day;
    const mine = ++seq;
    set({ loading: true, error: null });
    try {
      const bills = await getBillsForDay(shopId, day);
      if (mine === seq) set({ bills, loadedDay: day, loading: false });
    } catch (e) {
      if (mine === seq) set({ loading: false, error: e instanceof Error ? e.message : String(e) });
    }
  },
}));

useCloseFlow.subscribe((s, prev) => {
  if (s.phase !== prev.phase && (s.phase === 'closed' || s.phase === 'paid')) {
    const { day, shopId } = useBills.getState();
    if (shopId && day === istTodayYmd()) void useBills.getState().load(shopId);
  }
});
