// The owner's catalogue, loaded once per shop by the owner layout and shared by every tab and by
// the voice loop (which must never apply a reply against an empty catalogue).
import type { CatalogueItem, Uuid } from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { getCatalogue } from '@/lib/db.ts';

import type { CatalogueIndex } from './applyIntents.ts';

export interface OwnerCatalogueState {
  shopId: Uuid | null;
  items: CatalogueItem[];
  index: CatalogueIndex;
  /** Resolves to the index once loaded; voice replies wait on it. */
  ready: Promise<CatalogueIndex>;
  error: string | null;
  /** When this device last loaded the catalogue or changed an item / a rate (epoch ms). Sent with
   *  every voice request, so the voice server does not answer from an older copy. */
  changedAt: number | null;
  load(shopId: Uuid | null): Promise<CatalogueIndex>;
  /** Re-fetch the current shop's catalogue (after a price change or a new item). Keeps the old
   *  rows on screen until the new ones arrive. */
  reload(): Promise<CatalogueIndex>;
}

const empty: CatalogueIndex = new Map();
let seq = 0;

export const useOwnerCatalogue = create<OwnerCatalogueState>((set, get) => ({
  shopId: null,
  items: [],
  index: empty,
  ready: Promise.resolve(empty),
  error: null,
  changedAt: null,

  load(shopId) {
    if (shopId === get().shopId && get().items.length > 0) return get().ready;
    const mine = ++seq;
    if (!shopId) {
      set({ shopId: null, items: [], index: empty, ready: Promise.resolve(empty), error: null, changedAt: null });
      return get().ready;
    }
    const ready = getCatalogue(shopId).then(
      (rows) => {
        const index: CatalogueIndex = new Map(rows.map((c) => [c.shop_product_id, c]));
        if (mine === seq) set({ items: rows, index, error: null });
        return index;
      },
      (e: unknown) => {
        if (mine === seq) set({ error: e instanceof Error ? e.message : 'Could not load items' });
        return empty;
      },
    );
    set({ shopId, ready, changedAt: Date.now(), ...(shopId !== get().shopId ? { items: [], index: empty } : {}) });
    return ready;
  },

  reload() {
    const shopId = get().shopId;
    if (!shopId) return get().ready;
    const mine = ++seq;
    const ready = getCatalogue(shopId).then(
      (rows) => {
        const index: CatalogueIndex = new Map(rows.map((c) => [c.shop_product_id, c]));
        if (mine === seq) set({ items: rows, index, error: null });
        return index;
      },
      () => get().index,
    );
    set({ ready, changedAt: Date.now() });
    return ready;
  },
}));
