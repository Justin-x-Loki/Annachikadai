// Distributor mode (migration 0023): reads and RPCs. RLS decides what each caller sees: an owner
// sees its own shop's supply orders, a distributor the orders sent to it.
// The new tables are not in database.types.ts until the types are regenerated, so queries go
// through an untyped view of the client and map rows by hand (supply.ts).
import type { SupabaseClient } from '@supabase/supabase-js';

import type {
  Distributor,
  SupplyKind,
  SupplyOrder,
  SupplyReason,
  SupplySettle,
  Uuid,
} from '@shared/contracts/types.ts';

import { istDayRangeIso } from './billDay.ts';
import { asDbError, callUntypedRpc } from './db.ts';
import { supabase } from './supabase.ts';
import { sortSupplyOrders, toSupplyOrder, type SupplyOrderRow } from './supply.ts';

const db = supabase as unknown as SupabaseClient;

const ORDER_COLS = '*, supply_order_items(*)';

function rows(data: unknown): SupplyOrderRow[] {
  return (data ?? []) as SupplyOrderRow[];
}

/** One distributor row (the distributor itself, or the owner's linked one). */
export async function getDistributor(id: Uuid): Promise<Distributor | null> {
  const { data, error } = await db.from('distributors').select('id, name, area, phone, upi_vpa').eq('id', id).maybeSingle();
  if (error) throw asDbError(error);
  return (data as Distributor | null) ?? null;
}

/** Owner: the shop's primary distributor, or null when none is linked (or 0023 is missing). */
export async function getShopDistributor(shopId: Uuid): Promise<Distributor | null> {
  const { data, error } = await db
    .from('shop_distributors')
    .select('distributors(id, name, area, phone, upi_vpa)')
    .eq('shop_id', shopId)
    .eq('is_primary', true)
    .maybeSingle();
  if (error) throw asDbError(error);
  const d = (data as { distributors: Distributor | null } | null)?.distributors;
  return d ?? null;
}

/** Owner: the distributor's buying price per product_id. */
export async function getPriceList(distributorId: Uuid): Promise<Map<Uuid, number>> {
  const out = new Map<Uuid, number>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('distributor_products')
      .select('product_id, price_paise')
      .eq('distributor_id', distributorId)
      .eq('active', true)
      .order('product_id')
      .range(from, from + 999);
    if (error) throw asDbError(error);
    const page = (data ?? []) as { product_id: string; price_paise: number }[];
    for (const r of page) out.set(r.product_id, r.price_paise);
    if (page.length < 1000) break;
  }
  return out;
}

/** Owner: active orders plus the latest 30 closed ones, newest first. */
export async function getShopSupplyOrders(shopId: Uuid): Promise<SupplyOrder[]> {
  const [active, closed] = await Promise.all([
    db.from('supply_orders').select(ORDER_COLS).eq('shop_id', shopId).in('status', ['placed', 'accepted', 'dispatched']).order('order_no', { ascending: false }).limit(200),
    db.from('supply_orders').select(ORDER_COLS).eq('shop_id', shopId).in('status', ['delivered', 'rejected', 'cancelled']).order('order_no', { ascending: false }).limit(30),
  ]);
  if (active.error) throw asDbError(active.error);
  if (closed.error) throw asDbError(closed.error);
  return sortSupplyOrders([...rows(active.data), ...rows(closed.data)].map((r) => toSupplyOrder(r)));
}

/** Distributor: every active order plus orders created in [from, to). */
export async function getDistributorOrders(distributorId: Uuid, fromIso: string, toIso: string): Promise<SupplyOrder[]> {
  const [active, ranged] = await Promise.all([
    db.from('supply_orders').select(ORDER_COLS).eq('distributor_id', distributorId).in('status', ['placed', 'accepted', 'dispatched']).order('order_no', { ascending: false }).limit(500),
    db.from('supply_orders').select(ORDER_COLS).eq('distributor_id', distributorId).gte('created_at', fromIso).lt('created_at', toIso).order('order_no', { ascending: false }).limit(500),
  ]);
  if (active.error) throw asDbError(active.error);
  if (ranged.error) throw asDbError(ranged.error);
  const byId = new Map<string, SupplyOrder>();
  for (const r of [...rows(active.data), ...rows(ranged.data)]) byId.set(r.id, toSupplyOrder(r));
  return sortSupplyOrders([...byId.values()]);
}

/** Distributor box: one order by its "SO-00042" reference (or plain number). */
export async function findDistributorOrder(distributorId: Uuid, ref: string): Promise<SupplyOrder | null> {
  const n = Number(ref.replace(/[^0-9]/g, ''));
  if (!Number.isInteger(n) || n <= 0) return null;
  const { data, error } = await db.from('supply_orders').select(ORDER_COLS).eq('distributor_id', distributorId).eq('order_no', n).maybeSingle();
  if (error) throw asDbError(error);
  return data ? toSupplyOrder(data as SupplyOrderRow) : null;
}

export async function getSupplyOrder(id: Uuid): Promise<SupplyOrder | null> {
  const { data, error } = await db.from('supply_orders').select(ORDER_COLS).eq('id', id).maybeSingle();
  if (error) throw asDbError(error);
  return data ? toSupplyOrder(data as SupplyOrderRow) : null;
}

/** Bill box Purchases: restock orders paid on the day, and credit returns delivered on it. */
export async function getPurchasesForDay(shopId: Uuid, ymd: string): Promise<{ paid: SupplyOrder[]; credits: SupplyOrder[] }> {
  const { from, to } = istDayRangeIso(ymd);
  const [paid, credits] = await Promise.all([
    db.from('supply_orders').select(ORDER_COLS).eq('shop_id', shopId).eq('pay_status', 'paid').gte('paid_at', from).lt('paid_at', to).order('paid_at', { ascending: false }),
    db.from('supply_orders').select(ORDER_COLS).eq('shop_id', shopId).eq('kind', 'return').eq('settle', 'credit').eq('status', 'delivered').gte('delivered_at', from).lt('delivered_at', to).order('delivered_at', { ascending: false }),
  ]);
  if (paid.error) throw asDbError(paid.error);
  if (credits.error) throw asDbError(credits.error);
  return { paid: rows(paid.data).map((r) => toSupplyOrder(r)), credits: rows(credits.data).map((r) => toSupplyOrder(r)) };
}

/** Shops by id (names for the distributor's screens; shops are public-read). */
export async function getShopNames(ids: readonly Uuid[]): Promise<Map<Uuid, { name: string; area: string }>> {
  const out = new Map<Uuid, { name: string; area: string }>();
  if (ids.length === 0) return out;
  const { data, error } = await db.from('shops').select('id, name, area').in('id', [...ids]);
  if (error) throw asDbError(error);
  for (const r of (data ?? []) as { id: string; name: string; area: string }[]) out.set(r.id, { name: r.name, area: r.area });
  return out;
}

/** Distributor: the shops it serves. */
export async function getServedShopIds(distributorId: Uuid): Promise<Uuid[]> {
  const { data, error } = await db.from('shop_distributors').select('shop_id').eq('distributor_id', distributorId);
  if (error) throw asDbError(error);
  return ((data ?? []) as { shop_id: string }[]).map((r) => r.shop_id);
}

// ---------------------------------------------------------------------------
// RPCs
// ---------------------------------------------------------------------------

const order = (r: unknown): SupplyOrder => toSupplyOrder(r as SupplyOrderRow);

export interface SupplyLineInput {
  shop_product_id: Uuid;
  qty: number;
  reason?: SupplyReason;
}

export const placeSupplyOrder = async (args: {
  clientOrderId: Uuid;
  kind: SupplyKind;
  settle: SupplySettle | null;
  items: SupplyLineInput[];
  note?: string | null;
}): Promise<SupplyOrder> =>
  order(
    await callUntypedRpc('place_supply_order', {
      p_client_order_id: args.clientOrderId,
      p_kind: args.kind,
      p_settle: args.settle,
      p_items: args.items,
      p_note: args.note ?? null,
    }),
  );

export const cancelSupplyOrder = async (id: Uuid): Promise<SupplyOrder> =>
  order(await callUntypedRpc('cancel_supply_order', { p_order_id: id }));

export const paySupplyOrder = async (id: Uuid, mode: 'upi' | 'cash', useCredit = true): Promise<SupplyOrder> =>
  order(await callUntypedRpc('pay_supply_order', { p_order_id: id, p_mode: mode, p_use_credit: useCredit }));

export interface SupplyCredit {
  distributor_id: Uuid | null;
  credit_paise: number;
  due_paise: number;
}
export const getSupplyCredit = (): Promise<SupplyCredit> => callUntypedRpc('get_supply_credit', {});

export const acceptSupplyOrder = async (id: Uuid, etaIso: string): Promise<SupplyOrder> =>
  order(await callUntypedRpc('accept_supply_order', { p_order_id: id, p_eta: etaIso }));

export const rejectSupplyOrder = async (id: Uuid, reason: string | null): Promise<SupplyOrder> =>
  order(await callUntypedRpc('reject_supply_order', { p_order_id: id, p_reason: reason }));

export const setSupplyEta = async (id: Uuid, etaIso: string): Promise<SupplyOrder> =>
  order(await callUntypedRpc('set_supply_eta', { p_order_id: id, p_eta: etaIso }));

export const advanceSupplyOrder = async (id: Uuid): Promise<SupplyOrder> =>
  order(await callUntypedRpc('advance_supply_order', { p_order_id: id }));

export interface DistributorSummary {
  orders: number;
  delivered_paise: number;
  received_paise: number;
  credit_issued_paise: number;
  outstanding_paise: number;
  by_shop: { shop_id: Uuid; outstanding_paise: number }[];
}
export const getDistributorSummary = (fromIso: string, toIso: string): Promise<DistributorSummary> =>
  callUntypedRpc('get_distributor_summary', { p_from: fromIso, p_to: toIso });
