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
  /** A rate was just saved here, or changed on another device (Realtime): use it at once, before the
   *  next reload. Open bills follow (billStore.ts). */
  priceChanged(shopProductId: Uuid, pricePaise: number): void;
}

const empty: CatalogueIndex = new Map();
let seq = 0;

/** A load that failed or came back empty is tried again after these waits (then every last one). */
export const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
let loading = 0;
/** Counts fetches under way (priceChanged). */
function fetchCatalogue(shopId: Uuid): Promise<CatalogueItem[]> {
  loading++;
  return getCatalogue(shopId).finally(() => loading--);
}
/** Signed out or left the owner screens: stop asking. */
export function stopCatalogueRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

/** Only while there is no list at all: an old list on screen is better than none. An empty answer (a
 *  shop with no items yet) is asked for a few more times, a failed load until it works. */
function retryIfEmpty(failed: boolean): void {
  stopCatalogueRetry();
  const { items, shopId, load } = useOwnerCatalogue.getState();
  if (items.length > 0) {
    retries = 0;
    return;
  }
  if (!failed && retries >= RETRY_DELAYS_MS.length) return;
  const wait = RETRY_DELAYS_MS[Math.min(retries, RETRY_DELAYS_MS.length - 1)]!;
  retries++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void load(shopId);
  }, wait);
}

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
    stopCatalogueRetry();
    if (shopId !== get().shopId) retries = 0;
    if (!shopId) {
      set({ shopId: null, items: [], index: empty, ready: Promise.resolve(empty), error: null, changedAt: null });
      return get().ready;
    }
    const ready = fetchCatalogue(shopId).then(
      (rows) => {
        const index: CatalogueIndex = new Map(rows.map((c) => [c.shop_product_id, c]));
        if (mine === seq) {
          set({ items: rows, index, error: null });
          retryIfEmpty(false);
        }
        return index;
      },
      (e: unknown) => {
        if (mine === seq) {
          set({ error: e instanceof Error ? e.message : 'Could not load items' });
          retryIfEmpty(true);
        }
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
    stopCatalogueRetry();
    const ready = fetchCatalogue(shopId).then(
      (rows) => {
        const index: CatalogueIndex = new Map(rows.map((c) => [c.shop_product_id, c]));
        if (mine === seq) {
          set({ items: rows, index, error: null });
          retryIfEmpty(false);
        }
        return index;
      },
      () => {
        if (mine === seq) retryIfEmpty(true);
        return get().index;
      },
    );
    set({ ready, changedAt: Date.now() });
    return ready;
  },

  priceChanged(id, pricePaise) {
    const old = get().index.get(id);
    if (!old || old.price_paise === pricePaise) return;
    const items = get().items.map((c) => (c.shop_product_id === id ? { ...c, price_paise: pricePaise } : c));
    const index: CatalogueIndex = new Map(items.map((c) => [c.shop_product_id, c]));
    set({ items, index, ready: Promise.resolve(index), changedAt: Date.now() });
    // A fetch under way may have read the old rate: ask again, the older answer is dropped.
    if (loading > 0) void get().reload();
  },
}));
