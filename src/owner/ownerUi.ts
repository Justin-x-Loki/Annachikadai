// Small cross-screen owner UI state (round 4 integration), no React: the voice loop asks for the
// camera, the Stock screen's Expiring filter and a catalogue refresh from any tab.
import { create } from 'zustand';

export type StockFilterRequest = 'all' | 'low' | 'out' | 'expiring';

export interface OwnerUiState {
  /** The one camera sheet (owner layout) is open. */
  scanOpen: boolean;
  /** Stock screen: switch to this filter. `n` changes on every request so a repeat still applies. */
  stockFilter: { filter: StockFilterRequest; n: number } | null;
  /** Changes whenever a voice action changed prices / products: screens with their own copy reload. */
  catalogueTick: number;
  openScan(): void;
  closeScan(): void;
  requestStockFilter(filter: StockFilterRequest): void;
  bumpCatalogue(): void;
}

export const useOwnerUi = create<OwnerUiState>((set, get) => ({
  scanOpen: false,
  stockFilter: null,
  catalogueTick: 0,
  openScan: () => set({ scanOpen: true }),
  closeScan: () => set({ scanOpen: false }),
  requestStockFilter: (filter) =>
    set({ stockFilter: { filter, n: (get().stockFilter?.n ?? 0) + 1 } }),
  bumpCatalogue: () => set({ catalogueTick: get().catalogueTick + 1 }),
}));

let consumed = 0;
/** The Stock screen takes a pending filter request once (also when it mounts after the request). */
export function takeStockFilter(): StockFilterRequest | null {
  const r = useOwnerUi.getState().stockFilter;
  if (!r || r.n === consumed) return null;
  consumed = r.n;
  return r.filter;
}
