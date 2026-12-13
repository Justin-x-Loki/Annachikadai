// Owner Supply screen (distributor mode, 0023): the shop's distributor, its price list, the order
// or return being put together (by voice or by tap) and sending it. Pure helpers are exported for
// tests; the store holds one draft per signed-in shop (memory only).
import type {
  CatalogueItem,
  Distributor,
  SupplyKind,
  SupplyOrder,
  SupplyReason,
  SupplySettle,
  Unit,
  Uuid,
} from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { DbError } from '@/lib/db';
import { t } from '@/lib/i18n';
import type { StockLevels } from '@/lib/realtime';
import { getPriceList, getShopDistributor, getSupplyCredit, placeSupplyOrder } from '@/lib/supplyDb';

export interface SupplyLine {
  shop_product_id: Uuid;
  product_id: Uuid;
  name: string;
  unit: Unit;
  qty: number;
  /** The shop's own selling rate. */
  shop_price_paise: number;
  mrp_paise: number;
  /** Distributor's buying price; null = the distributor does not sell it. */
  cost_paise: number | null;
  /** Returns only. */
  reason: SupplyReason | null;
}

export type SupplyLoad = 'idle' | 'loading' | 'ready' | 'none' | 'missing' | 'error';

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function lineFor(item: CatalogueItem, qty: number, prices: ReadonlyMap<Uuid, number>, reason: SupplyReason | null): SupplyLine {
  return {
    shop_product_id: item.shop_product_id,
    product_id: item.product_id,
    name: item.name,
    unit: item.is_loose ? item.unit : 'pcs',
    qty: round3(qty),
    shop_price_paise: item.price_paise,
    mrp_paise: item.mrp_paise,
    cost_paise: prices.get(item.product_id) ?? null,
    reason,
  };
}

/** Adds lines; an item already in the draft gets the new qty added to it. */
export function mergeLines(lines: readonly SupplyLine[], adds: readonly SupplyLine[]): SupplyLine[] {
  const out = lines.map((l) => ({ ...l }));
  for (const a of adds) {
    const hit = out.find((l) => l.shop_product_id === a.shop_product_id);
    if (hit) hit.qty = round3(hit.qty + a.qty);
    else out.push({ ...a });
  }
  return out;
}

export function lineAmount(l: SupplyLine): number {
  return l.cost_paise === null ? 0 : Math.round(l.qty * l.cost_paise);
}

export interface DraftTotals {
  totalPaise: number;
  /** Selling value of the lines at the shop's rates (for the margin). */
  sellPaise: number;
  /** Lines the distributor does not sell (blocks sending). */
  notCarried: number;
}

export function draftTotals(lines: readonly SupplyLine[]): DraftTotals {
  let totalPaise = 0;
  let sellPaise = 0;
  let notCarried = 0;
  for (const l of lines) {
    if (l.cost_paise === null) notCarried++;
    totalPaise += lineAmount(l);
    sellPaise += Math.round(l.qty * l.shop_price_paise);
  }
  return { totalPaise, sellPaise, notCarried };
}

/**
 * Items at or below their reorder level, with an order qty that brings them to twice the level
 * (whole packs / whole kg), skipping items already in the draft.
 */
export function lowStockAdds(
  items: readonly CatalogueItem[],
  levels: Readonly<Record<Uuid, StockLevels>>,
  inDraft: ReadonlySet<Uuid>,
): { item: CatalogueItem; qty: number }[] {
  const out: { item: CatalogueItem; qty: number }[] = [];
  for (const item of items) {
    if (inDraft.has(item.shop_product_id)) continue;
    const lv = levels[item.shop_product_id];
    const stock = lv?.stock ?? item.stock;
    const reorder = lv?.reorder_level ?? item.reorder_level;
    if (!(reorder > 0) || stock > reorder) continue;
    const qty = Math.ceil(reorder * 2 - Math.max(stock, 0));
    if (qty > 0) out.push({ item, qty });
  }
  return out.sort((a, b) => a.item.name.localeCompare(b.item.name));
}

/** How much of an item has passed its expiry (the earliest batch when it is in the past). */
export function expiredQty(lv: StockLevels | undefined, today: string): number {
  if (!lv?.expires_on || lv.expires_on >= today) return 0;
  return Math.max(0, Number(lv.expiry_qty ?? lv.stock) || 0);
}

/** Error text for a failed send (the database's own sentence when it has one). */
export function supplyErrorText(e: unknown): string {
  if (e instanceof DbError && (e.code === 'PGRST202' || e.code === '42883' || e.code === 'PGRST205' || e.code === '42P01')) {
    return t('supply.needsUpdate');
  }
  return e instanceof Error && e.message ? e.message : t('common.error');
}

const isMissing = (e: unknown) =>
  e instanceof DbError && (e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST200' || /shop_distributors|distributors/.test(e.message));

function newClientId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // RFC 4122 v4 from Math.random (old browsers / test runners only).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface SupplyDraftState {
  shopId: Uuid | null;
  load: SupplyLoad;
  error: string | null;
  distributor: Distributor | null;
  prices: ReadonlyMap<Uuid, number>;
  creditPaise: number;
  duePaise: number;
  kind: SupplyKind;
  settle: SupplySettle;
  reason: SupplyReason;
  lines: SupplyLine[];
  sending: boolean;
  /** "Send this order?" is waiting for a spoken yes / no. */
  confirming: boolean;
  /** Idempotency key of the draft being sent (kept across retries until it succeeds). */
  clientOrderId: string;
  init(shopId: Uuid | null): Promise<void>;
  refreshMoney(): Promise<void>;
  setKind(kind: SupplyKind): void;
  setSettle(settle: SupplySettle): void;
  setReason(reason: SupplyReason): void;
  /** Adds catalogue items; returns the lines added and the names the distributor does not sell. */
  add(adds: readonly { item: CatalogueItem; qty: number }[]): { added: SupplyLine[]; notCarried: string[] };
  setQty(shopProductId: Uuid, qty: number): void;
  toggleReason(shopProductId: Uuid): void;
  remove(shopProductId: Uuid): void;
  clear(): void;
  setConfirming(on: boolean): void;
  send(): Promise<SupplyOrder>;
}

export const useSupplyDraft = create<SupplyDraftState>((set, get) => ({
  shopId: null,
  load: 'idle',
  error: null,
  distributor: null,
  prices: new Map(),
  creditPaise: 0,
  duePaise: 0,
  kind: 'restock',
  settle: 'swap',
  reason: 'damaged',
  lines: [],
  sending: false,
  confirming: false,
  clientOrderId: newClientId(),

  async init(shopId) {
    if (!shopId) return set({ shopId: null, load: 'idle', distributor: null, prices: new Map(), lines: [] });
    if (shopId !== get().shopId) set({ shopId, lines: [], distributor: null, prices: new Map(), load: 'loading', error: null });
    else if (get().load === 'ready') {
      void get().refreshMoney();
      return;
    }
    try {
      const distributor = await getShopDistributor(shopId);
      if (get().shopId !== shopId) return;
      if (!distributor) return set({ load: 'none', distributor: null });
      const prices = await getPriceList(distributor.id);
      if (get().shopId !== shopId) return;
      // Lines added before the price list arrived get their buying price now.
      const lines = get().lines.map((l) => ({ ...l, cost_paise: prices.get(l.product_id) ?? null }));
      set({ distributor, prices, lines, load: 'ready', error: null });
      void get().refreshMoney();
    } catch (e) {
      if (get().shopId !== shopId) return;
      set(isMissing(e) ? { load: 'missing', error: null } : { load: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  },

  async refreshMoney() {
    try {
      const c = await getSupplyCredit();
      set({ creditPaise: c.credit_paise ?? 0, duePaise: c.due_paise ?? 0 });
    } catch {
      // Shown as 0; the orders list still works.
    }
  },

  setKind(kind) {
    if (kind === get().kind) return;
    // An order and a return are different drafts: switching starts a clean one.
    set({ kind, lines: [], confirming: false, clientOrderId: newClientId() });
  },
  setSettle: (settle) => set({ settle }),
  setReason(reason) {
    set({ reason });
  },

  add(adds) {
    const { prices, kind, reason } = get();
    const lines = adds.map((a) => lineFor(a.item, a.qty, prices, kind === 'return' ? reason : null));
    const notCarried = get().load === 'ready' ? lines.filter((l) => l.cost_paise === null).map((l) => l.name) : [];
    const keep = lines.filter((l) => !notCarried.includes(l.name));
    set({ lines: mergeLines(get().lines, keep), confirming: false });
    return { added: keep, notCarried };
  },

  setQty(id, qty) {
    if (!(qty > 0)) return get().remove(id);
    set({ lines: get().lines.map((l) => (l.shop_product_id === id ? { ...l, qty: round3(qty) } : l)) });
  },
  toggleReason(id) {
    set({
      lines: get().lines.map((l) =>
        l.shop_product_id === id ? { ...l, reason: l.reason === 'expired' ? 'damaged' : 'expired' } : l,
      ),
    });
  },
  remove: (id) => set({ lines: get().lines.filter((l) => l.shop_product_id !== id) }),
  clear: () => set({ lines: [], confirming: false }),
  setConfirming: (on) => set({ confirming: on }),

  async send() {
    const { lines, kind, settle, clientOrderId, sending } = get();
    if (sending) throw new Error(t('supply.sending'));
    if (lines.length === 0) throw new Error(t('supply.nothingToSend'));
    set({ sending: true, confirming: false });
    try {
      const order = await placeSupplyOrder({
        clientOrderId,
        kind,
        settle: kind === 'return' ? settle : null,
        items: lines.map((l) => ({
          shop_product_id: l.shop_product_id,
          qty: l.qty,
          ...(kind === 'return' && l.reason ? { reason: l.reason } : {}),
        })),
      });
      set({ lines: [], clientOrderId: newClientId(), sending: false });
      return order;
    } catch (e) {
      set({ sending: false });
      throw e;
    }
  },
}));
