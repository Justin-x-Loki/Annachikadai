// Realtime hooks (task 2E). Each hook does an initial fetch, then keeps state fresh from
// postgres_changes. Realtime SUBSCRIBED fires before the server attaches the postgres_changes
// listener (docs/spikes.md (d)), so the channel counts as live only after the `system` message
// { extension: 'postgres_changes', status: 'ok' }, and we refetch then to close the gap. We also
// refetch whenever the channel re-subscribes (that message arrives again) and on web focus.
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { CustomerOrder, CustomerOrderItem, OrderStatus, StockBand, SupplyOrder, Uuid } from '@shared/contracts/types.ts';
import { indiaToday } from '@shared/lang/dates.ts';
import { freshStock, stockBand, type DatedStock } from '@shared/stock.ts';

import type { Database } from './database.types.ts';
import { supabase } from './supabase.ts';
import { mergeSupplyOrder, toSupplyOrder, type SupplyOrderRow } from './supply.ts';
import { getSupplyOrder } from './supplyDb.ts';

type OrderRow = Database['public']['Tables']['customer_orders']['Row'];
type OrderItemRow = Database['public']['Tables']['customer_order_items']['Row'];
type OrderWithItems = OrderRow & { customer_order_items?: OrderItemRow[] | null };

export interface ShopOrdersResult {
  orders: CustomerOrder[];
  loading: boolean;
  refetch(): Promise<void>;
}

export interface OrderChannelResult {
  order: CustomerOrder | null;
  loading: boolean;
}

export interface StockLevels {
  stock: number;
  reorder_level: number;
  /** Nearest expiry (0016); undefined on a database without the column. */
  expires_on?: string | null;
  /** How much of the stock carries that date, and the next later date (0021). */
  expiry_qty?: number | null;
  next_expires_on?: string | null;
}

/** The expiry part of an adjust_stock / set_expiry result. */
export type ExpiryFields = Pick<StockLevels, 'expires_on' | 'expiry_qty' | 'next_expires_on'>;

export interface ShopStockResult {
  /** Exact counts keyed by shop_product_id. Owner screens only (customers see bands). */
  levels: Record<Uuid, StockLevels>;
  loading: boolean;
  refetch(): Promise<void>;
  /** Apply a known change at once (the adjust_stock result), without waiting for Realtime. */
  setLevel(shopProductId: Uuid, stock: number): void;
  /** Apply a known expiry change (adjust_stock / set_expiry result, 0016) at once. */
  setExpiresOn(shopProductId: Uuid, expiry: ExpiryFields): void;
}

export interface StockChannelResult {
  /** Keyed by shop_product_id. */
  bands: Record<Uuid, StockBand>;
  /** Exact count only for items running low (in stock, at or below the reorder level), for
   *  "Only 3 left". Items with plenty of stock or none are not listed. */
  lowCounts: Record<Uuid, number>;
  loading: boolean;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export function toOrder(row: OrderRow | OrderWithItems, items?: CustomerOrderItem[]): CustomerOrder {
  const embedded = (row as OrderWithItems).customer_order_items;
  const order: CustomerOrder = {
    id: row.id,
    shop_id: row.shop_id,
    customer_id: row.customer_id,
    order_code: row.order_code,
    status: row.status as OrderStatus,
    total_paise: row.total_paise,
    created_at: row.created_at,
    ready_at: row.ready_at,
    completed_at: row.completed_at,
  };
  const list = items ?? (embedded ? (embedded as unknown as CustomerOrderItem[]) : undefined);
  if (list) order.items = list;
  return order;
}

const isActive = (o: CustomerOrder) => o.status === 'placed' || o.status === 'ready';

/** Active orders first, then the rest; newest first inside each group. */
export function sortOrders(orders: CustomerOrder[]): CustomerOrder[] {
  return [...orders].sort((a, b) => {
    const g = Number(isActive(b)) - Number(isActive(a));
    if (g !== 0) return g;
    return a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0;
  });
}

/** Merges one changed order into the list (keeps known items, drops cancelled). */
export function mergeOrder(orders: CustomerOrder[], next: CustomerOrder): CustomerOrder[] {
  const prev = orders.find((o) => o.id === next.id);
  const rest = orders.filter((o) => o.id !== next.id);
  if (next.status === 'cancelled') return sortOrders(rest);
  return sortOrders([...rest, { ...next, items: next.items ?? prev?.items }]);
}

type BandRow = DatedStock & { id: string; reorder_level: number };

/** Customers see what can be sold: stock past its date counts as none. */
export function bandsFromRows(rows: BandRow[], today: string = indiaToday()): Record<Uuid, StockBand> {
  const bands: Record<Uuid, StockBand> = {};
  for (const r of rows) bands[r.id] = stockBand(freshStock(r, today), Number(r.reorder_level));
  return bands;
}

/** Counts of the items that are running low (few_left band) only. */
export function lowCountsFromRows(rows: BandRow[], today: string = indiaToday()): Record<Uuid, number> {
  const counts: Record<Uuid, number> = {};
  for (const r of rows) {
    const stock = freshStock(r, today);
    if (stockBand(stock, Number(r.reorder_level)) === 'few_left') counts[r.id] = stock;
  }
  return counts;
}

function startOfTodayIso(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

// ---------------------------------------------------------------------------
// Shared subscription plumbing
// ---------------------------------------------------------------------------

let channelSeq = 0;

type Change = RealtimePostgresChangesPayload<Record<string, unknown>>;

interface LiveOptions {
  /** Null disables the hook. Also the effect dependency: a new key rebuilds everything. */
  key: string | null;
  table: string;
  filter: string;
  /** Initial and gap-closing fetch. */
  load: () => Promise<void>;
  onChange: (change: Change) => void;
}

/** Subscribes, refetches on live/reconnect/focus, and cleans up. Returns refetch. */
function useLive(opts: LiveOptions): () => Promise<void> {
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });
  const { key, table, filter } = opts;

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const run = () => {
      if (!cancelled) void ref.current.load().catch(() => {});
    };
    run();

    const channel = supabase.channel(`${table}:${key}:${++channelSeq}`);
    channel.on('system', {}, (p: { extension?: string; status?: string }) => {
      if (p.extension === 'postgres_changes' && p.status === 'ok') run();
    });
    channel.on('postgres_changes', { event: '*', schema: 'public', table, filter }, (change) => {
      if (!cancelled) ref.current.onChange(change as Change);
    });
    channel.subscribe();

    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') run();
    };
    const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
    const hasDocument = typeof document !== 'undefined' && typeof document.addEventListener === 'function';
    if (hasWindow) window.addEventListener('focus', onVisible);
    if (hasDocument) document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      if (hasWindow) window.removeEventListener('focus', onVisible);
      if (hasDocument) document.removeEventListener('visibilitychange', onVisible);
      void supabase.removeChannel(channel);
    };
  }, [key, table, filter]);

  return useCallback(() => ref.current.load(), []);
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

async function fetchOrderWithItems(id: Uuid): Promise<CustomerOrder | null> {
  const { data, error } = await supabase
    .from('customer_orders')
    .select('*, customer_order_items(*)')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data ? toOrder(data as OrderWithItems) : null;
}

/** Owner inbox: postgres_changes on customer_orders filtered by shop_id. */
export function useShopOrders(shopId: Uuid | null): ShopOrdersResult {
  const seq = useRef(0);
  const [state, setState] = useState<{ shopId: Uuid | null; orders: CustomerOrder[]; loaded: boolean }>({
    shopId: null,
    orders: [],
    loaded: false,
  });

  const load = useCallback(async () => {
    if (!shopId) return;
    const mine = ++seq.current;
    const { data, error } = await supabase
      .from('customer_orders')
      .select('*, customer_order_items(*)')
      .eq('shop_id', shopId)
      .or(`status.in.(placed,ready),and(status.eq.completed,completed_at.gte.${startOfTodayIso()})`)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    const orders = sortOrders((data as OrderWithItems[]).map((r) => toOrder(r)));
    if (mine === seq.current) setState({ shopId, orders, loaded: true });
  }, [shopId]);

  const onChange = useCallback((change: Change) => {
    if (change.eventType === 'DELETE') {
      const id = (change.old as { id?: string }).id;
      if (id) setState((s) => ({ ...s, orders: s.orders.filter((o) => o.id !== id) }));
      return;
    }
    const row = change.new as unknown as OrderRow;
    setState((s) => ({ ...s, orders: mergeOrder(s.orders, toOrder(row)) }));
    // Realtime rows carry no items; fetch them for this one order.
    void fetchOrderWithItems(row.id)
      .then((full) => {
        if (full) setState((s) => ({ ...s, orders: mergeOrder(s.orders, full) }));
      })
      .catch(() => {});
  }, []);

  const refetch = useLive({ key: shopId, table: 'customer_orders', filter: `shop_id=eq.${shopId}`, load, onChange });

  const current = state.shopId === shopId;
  return {
    orders: current ? state.orders : [],
    loading: shopId !== null && !(current && state.loaded),
    refetch,
  };
}

/** Customer order page: postgres_changes on customer_orders filtered by id. */
export function useOrderChannel(orderId: Uuid | null): OrderChannelResult {
  const seq = useRef(0);
  const [state, setState] = useState<{ orderId: Uuid | null; order: CustomerOrder | null; loaded: boolean }>({
    orderId: null,
    order: null,
    loaded: false,
  });

  const load = useCallback(async () => {
    if (!orderId) return;
    const mine = ++seq.current;
    const order = await fetchOrderWithItems(orderId);
    if (mine === seq.current) setState({ orderId, order, loaded: true });
  }, [orderId]);

  const onChange = useCallback((change: Change) => {
    if (change.eventType === 'DELETE') {
      setState((s) => ({ ...s, order: null }));
      return;
    }
    const row = change.new as unknown as OrderRow;
    setState((s) => ({ ...s, order: toOrder(row, s.order?.items) }));
  }, []);

  useLive({ key: orderId, table: 'customer_orders', filter: `id=eq.${orderId}`, load, onChange });

  const current = state.orderId === orderId;
  return {
    order: current ? state.order : null,
    loading: orderId !== null && !(current && state.loaded),
  };
}

/** Customer shop screen: postgres_changes on shop_products filtered by shop_id. */
export function useStockChannel(shopId: Uuid | null): StockChannelResult {
  const seq = useRef(0);
  const [state, setState] = useState<{
    shopId: Uuid | null;
    bands: Record<Uuid, StockBand>;
    lowCounts: Record<Uuid, number>;
    loaded: boolean;
  }>({
    shopId: null,
    bands: {},
    lowCounts: {},
    loaded: false,
  });

  const load = useCallback(async () => {
    if (!shopId) return;
    const mine = ++seq.current;
    const all: BandRow[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from('shop_products')
        // '*' rather than a column list: the expiry columns may not exist on an older database.
        .select('*')
        .eq('shop_id', shopId)
        .order('id')
        .range(from, from + 999);
      if (error) throw error;
      all.push(...data);
      if (data.length < 1000) break;
    }
    const bands = bandsFromRows(all);
    const lowCounts = lowCountsFromRows(all);
    if (mine === seq.current) setState({ shopId, bands, lowCounts, loaded: true });
  }, [shopId]);

  const onChange = useCallback((change: Change) => {
    if (change.eventType === 'DELETE') {
      const id = (change.old as { id?: string }).id;
      if (id) {
        setState((s) => {
          const bands = { ...s.bands };
          const lowCounts = { ...s.lowCounts };
          delete bands[id];
          delete lowCounts[id];
          return { ...s, bands, lowCounts };
        });
      }
      return;
    }
    const row = change.new as unknown as BandRow;
    setState((s) => {
      const lowCounts = { ...s.lowCounts };
      delete lowCounts[row.id];
      return {
        ...s,
        bands: { ...s.bands, ...bandsFromRows([row]) },
        lowCounts: { ...lowCounts, ...lowCountsFromRows([row]) },
      };
    });
  }, []);

  useLive({ key: shopId, table: 'shop_products', filter: `shop_id=eq.${shopId}`, load, onChange });

  const current = state.shopId === shopId;
  return {
    bands: current ? state.bands : {},
    lowCounts: current ? state.lowCounts : {},
    loading: shopId !== null && !(current && state.loaded),
  };
}

/**
 * Owner Stock tab and counter: live exact stock per item of the owner's shop. `onPrice` (a stable
 * function) gets every rate seen, so a rate changed on another device reaches this one.
 */
export function useShopStock(shopId: Uuid | null, onPrice?: (shopProductId: Uuid, pricePaise: number) => void): ShopStockResult {
  const seq = useRef(0);
  const [state, setState] = useState<{ shopId: Uuid | null; levels: Record<Uuid, StockLevels>; loaded: boolean }>({
    shopId: null,
    levels: {},
    loaded: false,
  });

  const load = useCallback(async () => {
    if (!shopId) return;
    const mine = ++seq.current;
    const levels: Record<Uuid, StockLevels> = {};
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from('shop_products')
        // '*' rather than a column list: expires_on (0016) may not exist on an older database.
        .select('*')
        .eq('shop_id', shopId)
        .order('id')
        .range(from, from + 999);
      if (error) throw error;
      for (const r of data) levels[r.id] = toLevels(r);
      if (data.length < 1000) break;
    }
    if (mine === seq.current) setState({ shopId, levels, loaded: true });
  }, [shopId]);

  const onChange = useCallback((change: Change) => {
    if (change.eventType === 'DELETE') {
      const id = (change.old as { id?: string }).id;
      if (id) {
        setState((s) => {
          const levels = { ...s.levels };
          delete levels[id];
          return { ...s, levels };
        });
      }
      return;
    }
    const row = change.new as { id: string; stock: number; reorder_level: number; price_paise?: number } & ExpiryFields;
    setState((s) => ({ ...s, levels: { ...s.levels, [row.id]: toLevels(row) } }));
    if (typeof row.price_paise === 'number') onPrice?.(row.id, row.price_paise);
  }, [onPrice]);

  const refetch = useLive({ key: shopId, table: 'shop_products', filter: `shop_id=eq.${shopId}`, load, onChange });

  const setLevel = useCallback((shopProductId: Uuid, stock: number) => {
    setState((s) => {
      const old = s.levels[shopProductId];
      if (!old) return s;
      return { ...s, levels: { ...s.levels, [shopProductId]: { ...old, stock } } };
    });
  }, []);

  const setExpiresOn = useCallback((shopProductId: Uuid, expiry: ExpiryFields) => {
    setState((s) => {
      const old = s.levels[shopProductId];
      if (!old) return s;
      return { ...s, levels: { ...s.levels, [shopProductId]: { ...old, ...expiryFields(expiry) } } };
    });
  }, []);

  const current = state.shopId === shopId;
  return {
    levels: current ? state.levels : EMPTY_LEVELS,
    loading: shopId !== null && !(current && state.loaded),
    refetch,
    setLevel,
    setExpiresOn,
  };
}

const EMPTY_LEVELS: Record<Uuid, StockLevels> = {};

export function toLevels(r: { stock: number; reorder_level: number } & ExpiryFields): StockLevels {
  return { stock: Number(r.stock), reorder_level: Number(r.reorder_level), ...expiryFields(r) };
}

/** Only the fields the database has: a column that is missing stays missing. */
export function expiryFields(r: ExpiryFields): ExpiryFields {
  const out: ExpiryFields = {};
  if (r.expires_on !== undefined) out.expires_on = r.expires_on;
  if (r.expiry_qty !== undefined) out.expiry_qty = r.expiry_qty === null ? null : Number(r.expiry_qty);
  if (r.next_expires_on !== undefined) out.next_expires_on = r.next_expires_on;
  return out;
}

// ---------------------------------------------------------------------------
// Distributor mode (0023): supply orders, live for both sides
// ---------------------------------------------------------------------------

export interface SupplyOrdersResult {
  orders: SupplyOrder[];
  loading: boolean;
  error: string | null;
  refetch(): Promise<void>;
  /** Apply a known change at once (an RPC result), without waiting for Realtime. */
  put(order: SupplyOrder): void;
}

/**
 * `side`: 'shop' (owner: filter shop_id) or 'distributor' (filter distributor_id). `load` returns the
 * full list for the screen; Realtime rows (no items) are merged and their lines fetched once.
 */
export function useSupplyOrders(side: 'shop' | 'distributor', id: Uuid | null, load: () => Promise<SupplyOrder[]>, extraKey = ''): SupplyOrdersResult {
  const seq = useRef(0);
  const key = id ? `${side}:${id}:${extraKey}` : null;
  const [state, setState] = useState<{ key: string | null; orders: SupplyOrder[]; loaded: boolean; error: string | null }>({
    key: null,
    orders: [],
    loaded: false,
    error: null,
  });

  const doLoad = useCallback(async () => {
    if (!key) return;
    const mine = ++seq.current;
    try {
      const orders = await load();
      if (mine === seq.current) setState({ key, orders, loaded: true, error: null });
    } catch (e) {
      if (mine === seq.current) setState((s) => ({ ...s, key, loaded: true, error: e instanceof Error ? e.message : String(e) }));
    }
    // `load` is rebuilt by callers each render; the key carries what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const put = useCallback((order: SupplyOrder) => {
    setState((s) => ({ ...s, orders: mergeSupplyOrder(s.orders, order) }));
  }, []);

  const onChange = useCallback((change: Change) => {
    if (change.eventType === 'DELETE') {
      const gone = (change.old as { id?: string }).id;
      if (gone) setState((s) => ({ ...s, orders: s.orders.filter((o) => o.id !== gone) }));
      return;
    }
    const row = change.new as unknown as SupplyOrderRow;
    setState((s) => ({ ...s, orders: mergeSupplyOrder(s.orders, toSupplyOrder(row)) }));
    void getSupplyOrder(row.id)
      .then((full) => {
        if (full) setState((s) => ({ ...s, orders: mergeSupplyOrder(s.orders, full) }));
      })
      .catch(() => {});
  }, []);

  const column = side === 'shop' ? 'shop_id' : 'distributor_id';
  const refetch = useLive({ key, table: 'supply_orders', filter: `${column}=eq.${id}`, load: doLoad, onChange });

  const current = state.key === key;
  return {
    orders: current ? state.orders : [],
    loading: key !== null && !(current && state.loaded),
    error: current ? state.error : null,
    refetch,
    put,
  };
}
