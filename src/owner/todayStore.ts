// Today's closed bills for the owner top bar: the "N bills · ₹X today" chip.
// Loads when the counter mounts and again whenever the close sheet reports a closed or paid bill.
import type { Uuid } from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { getTodayBills, type TodayBill } from '@/lib/db';

import { useCloseFlow } from './closeFlow';
import { t } from '@/lib/i18n.ts';

export interface TodayState {
  shopId: Uuid | null;
  bills: TodayBill[];
  loaded: boolean;
  load(shopId: Uuid | null): Promise<void>;
}

let seq = 0;

export const useToday = create<TodayState>((set, get) => ({
  shopId: null,
  bills: [],
  loaded: false,
  async load(shopId) {
    if (!shopId) return set({ shopId: null, bills: [], loaded: false });
    if (shopId !== get().shopId) set({ shopId, bills: [], loaded: false });
    const mine = ++seq;
    try {
      const bills = await getTodayBills(shopId);
      if (mine === seq) set({ bills, loaded: true });
    } catch {
      // The chip and card are extras: keep what was shown, try again on the next close.
    }
  },
}));

useCloseFlow.subscribe((s, prev) => {
  if (s.phase !== prev.phase && (s.phase === 'closed' || s.phase === 'paid')) {
    void useToday.getState().load(useToday.getState().shopId);
  }
});

export function todaySummary(bills: readonly TodayBill[]): { count: number; totalPaise: number } {
  return { count: bills.length, totalPaise: bills.reduce((t, b) => t + b.total_paise, 0) };
}

export function paymentLabel(mode: string | null): string {
  if (mode === 'upi') return t('pay.upi');
  if (mode === 'cash') return t('pay.cash');
  if (mode === 'credit') return t('pay.creditUnpaid'); // khata: the money has not come in
  return t('pay.unpaid');
}
