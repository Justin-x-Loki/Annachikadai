// Native path: the stores on an async (AsyncStorage-like) storage instead of localStorage.
import type { Intent } from '@shared/contracts/intents.ts';
import type { CatalogueItem } from '@shared/contracts/types.ts';
import { describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/storage', () => {
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const kv = {
    getItem: async (k: string) => {
      await tick();
      return store.get(k) ?? null;
    },
    setItem: async (k: string, v: string) => {
      await tick();
      store.set(k, v);
    },
    removeItem: async (k: string) => {
      await tick();
      store.delete(k);
    },
  };
  return { appStorage: () => kv, requireAppStorage: () => kv, authStorage: kv };
});
vi.mock('@/lib/db.ts', () => ({ closeBill: vi.fn(), pickupOrder: vi.fn(), getBriefing: vi.fn() }));
vi.mock('@/lib/db', () => ({ placeOrder: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak: vi.fn(), cancel: vi.fn(), hasVoice: () => true }) }));

const { billsStorageKey, setBillScope, useBillStore } = await import('../billStore.ts');
const { useBriefingStore } = await import('../briefingStore.ts');

const oil: CatalogueItem = {
  shop_product_id: 'oil',
  product_id: 'p-oil',
  name: 'Oil 1 L',
  brand: null,
  category: 'x',
  pack_size: 1,
  unit: 'pcs',
  is_loose: false,
  price_paise: 14500,
  mrp_paise: 15000,
  stock: 5,
  reorder_level: 1,
};
const add: Intent = {
  type: 'add_items',
  items: [{ shop_product_id: 'oil', qty: 2, unit: 'pcs', spoken: 'oil', confidence: 0.9 }],
};
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('stores on async storage (native)', () => {
  it('open bills survive a restart: written async, rehydrated async under the same key', async () => {
    setBillScope('shop-a', 'user-1');
    await wait();
    useBillStore.getState().applyIntents([add], new Map([['oil', oil]]));
    await wait();
    const raw = store.get(billsStorageKey('shop-a', 'user-1'));
    expect(raw && JSON.parse(raw).state.bills['1'].lines[0].qty).toBe(2);

    // "Restart": memory wiped, scope set again, state comes back from storage.
    setBillScope(null, null);
    expect(useBillStore.getState().bills[1]).toBeUndefined();
    setBillScope('shop-a', 'user-1');
    await wait();
    expect(useBillStore.getState().bills[1]!.lines[0]!.qty).toBe(2);
    expect(useBillStore.getState().active).toBe(1);
  });

  it('briefing "played today" is read back from async storage', async () => {
    store.set('annachikadai.briefing.played:shop-a', '2026-12-10');
    const loading = useBriefingStore.getState().load('shop-a');
    expect(useBriefingStore.getState().playedDay).toBeNull(); // not known synchronously
    await wait();
    expect(useBriefingStore.getState().playedDay).toBe('2026-12-10');
    await loading.catch(() => {});
  });
});
