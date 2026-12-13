// Distributor screens: the shops this distributor serves (names for order cards and filters).
import type { Uuid } from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { getServedShopIds, getShopNames } from '@/lib/supplyDb';

export interface DistributorShopsState {
  distributorId: Uuid | null;
  shops: Map<Uuid, { name: string; area: string }>;
  load(distributorId: Uuid | null): Promise<void>;
  /** Names for shops seen in orders but not loaded yet (a shop linked after the first load). */
  ensure(ids: readonly Uuid[]): Promise<void>;
}

export const useDistributorShops = create<DistributorShopsState>((set, get) => ({
  distributorId: null,
  shops: new Map(),
  async load(distributorId) {
    if (!distributorId) return set({ distributorId: null, shops: new Map() });
    if (distributorId === get().distributorId && get().shops.size > 0) return;
    set({ distributorId });
    try {
      const ids = await getServedShopIds(distributorId);
      const shops = await getShopNames(ids);
      if (get().distributorId === distributorId) set({ shops });
    } catch {
      // Cards fall back to the shop id; the next load tries again.
    }
  },
  async ensure(ids) {
    const missing = ids.filter((id) => !get().shops.has(id));
    if (missing.length === 0) return;
    try {
      const more = await getShopNames([...new Set(missing)]);
      set({ shops: new Map([...get().shops, ...more]) });
    } catch {
      // ignore
    }
  },
}));

export function shopLabel(shops: ReadonlyMap<Uuid, { name: string; area: string }>, id: Uuid): string {
  const s = shops.get(id);
  return s ? `${s.name}, ${s.area}` : id.slice(0, 8);
}
