// What the Stock screen shares with the desktop top bar: the search text (the field lives in the
// top bar on desktop, on the screen on phones) and the item counts for the top bar's chip.
import { create } from 'zustand';

export interface StockViewState {
  query: string;
  setQuery(query: string): void;
  /** null until the Stock screen has loaded its items. */
  summary: { total: number; low: number; out: number } | null;
  setSummary(summary: StockViewState['summary']): void;
}

export const useStockView = create<StockViewState>((set) => ({
  query: '',
  setQuery: (query) => set({ query }),
  summary: null,
  setSummary: (summary) => set({ summary }),
}));
