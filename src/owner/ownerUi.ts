// Small cross-screen owner UI state (round 4 integration), no React: the voice loop asks for the
// camera, the Stock screen's Expiring filter and a catalogue refresh from any tab.
import { create } from 'zustand';

export type StockFilterRequest = 'all' | 'low' | 'out' | 'expiring';

/** Scan to bill: what the open scan sheet is for. 'stock' (Stock / More -> Scan item): receive
 *  stock. 'bill' (the counter's camera button): add the scanned item to the bill. */
export type ScanTarget = 'stock' | 'bill';

export interface OwnerUiState {
  /** The one camera sheet (owner layout) is open. */
  scanOpen: boolean;
  /** What the open sheet is for (kept after close; only read while open). */
  scanTarget: ScanTarget;
  /** Stock screen: switch to this filter. `n` changes on every request so a repeat still applies. */
  stockFilter: { filter: StockFilterRequest; n: number } | null;
  /** Changes whenever a voice action changed prices / products: screens with their own copy reload. */
  catalogueTick: number;
  /** The Supply tab is in view: voice requests go out in supply mode (distributor orders, 0023). */
  supplyOpen: boolean;
  setSupplyOpen(open: boolean): void;
  openScan(target?: ScanTarget): void;
  closeScan(): void;
  requestStockFilter(filter: StockFilterRequest): void;
  bumpCatalogue(): void;
}

export const useOwnerUi = create<OwnerUiState>((set, get) => ({
  scanOpen: false,
  scanTarget: 'stock',
  stockFilter: null,
  catalogueTick: 0,
  supplyOpen: false,
  setSupplyOpen: (open) => set({ supplyOpen: open }),
  openScan: (target = 'stock') => set({ scanOpen: true, scanTarget: target }),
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
