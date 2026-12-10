// Typed reads and RPC wrappers. RLS decides what each caller sees (0003_rls.sql).
import type { RpcArgs } from '@shared/contracts/rpc.ts';
import type {
  CatalogueItem,
  Language,
  Profile,
  Role,
  Shop,
  Unit,
  Uuid,
} from '@shared/contracts/types.ts';

import type { Database } from './database.types.ts';
import type { ClientRpcArgs, ClientRpcName, ClientRpcReturns } from './rpcTypes.ts';
import { supabase } from './supabase.ts';

type ProductRow = Database['public']['Tables']['products']['Row'];
type ShopProductRow = Database['public']['Tables']['shop_products']['Row'];
type ShopRow = Database['public']['Tables']['shops']['Row'];
type ProfileRow = Database['public']['Tables']['profiles']['Row'];

/** shop_products row with its embedded product (select `*, products(*)`). */
export type ShopProductWithProduct = ShopProductRow & { products: ProductRow | null };

export class DbError extends Error {
  readonly code: string | null;
  readonly details: string | null;
  constructor(message: string, code: string | null = null, details: string | null = null) {
    super(message);
    this.name = 'DbError';
    this.code = code;
    this.details = details;
  }
}

interface PgErrorLike {
  message: string;
  code?: string | null;
  details?: string | null;
}

function toDbError(error: PgErrorLike): DbError {
  return new DbError(error.message, error.code ?? null, error.details ?? null);
}

/** Pure mapping: joined row to the CatalogueItem contract. Null when the product is missing. */
export function toCatalogueItem(row: ShopProductWithProduct): CatalogueItem | null {
  const p = row.products;
  if (!p) return null;
  return {
    shop_product_id: row.id,
    product_id: row.product_id,
    name: p.name,
    brand: p.brand,
    category: p.category,
    pack_size: p.pack_size,
    unit: p.unit as Unit,
    is_loose: p.is_loose,
    price_paise: row.price_paise,
    mrp_paise: p.mrp_paise,
    stock: row.stock,
    reorder_level: row.reorder_level,
  };
}

export function toShop(row: ShopRow): Shop {
  return {
    id: row.id,
    name: row.name,
    area: row.area,
    upi_vpa: row.upi_vpa,
    languages: row.languages as Language[],
    is_test: row.is_test,
  };
}

export function toProfile(row: ProfileRow): Profile {
  return {
    user_id: row.user_id,
    role: row.role as Role,
    shop_id: row.shop_id,
    display_name: row.display_name,
  };
}

/** Customer-facing shop list. Test shops are excluded. */
export async function listShops(): Promise<Shop[]> {
  const { data, error } = await supabase
    .from('shops')
    .select('*')
    .eq('is_test', false)
    .order('name');
  if (error) throw toDbError(error);
  return data.map(toShop);
}

export async function getShop(id: Uuid): Promise<Shop | null> {
  const { data, error } = await supabase.from('shops').select('*').eq('id', id).maybeSingle();
  if (error) throw toDbError(error);
  return data ? toShop(data) : null;
}

export interface TodayBill {
  id: Uuid;
  bill_no: number;
  total_paise: number;
  payment_mode: string | null;
  created_at: string;
  item_count: number;
}

/** Midnight today in India (the shops' time zone), as an ISO timestamp. */
export function istMidnightIso(now: Date = new Date()): string {
  const IST_MS = 330 * 60_000;
  const ist = new Date(now.getTime() + IST_MS);
  return new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_MS,
  ).toISOString();
}

/** Closed bills since midnight IST, newest first (owner only under RLS). */
export async function getTodayBills(shopId: Uuid): Promise<TodayBill[]> {
  const { data, error } = await supabase
    .from('bills')
    .select('id, bill_no, total_paise, payment_mode, created_at, bill_items(count)')
    .eq('shop_id', shopId)
    .gte('created_at', istMidnightIso())
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) throw toDbError(error);
  return data.map((b) => ({
    id: b.id,
    bill_no: b.bill_no,
    total_paise: b.total_paise,
    payment_mode: b.payment_mode,
    created_at: b.created_at,
    item_count: (b.bill_items as unknown as { count: number }[] | null)?.[0]?.count ?? 0,
  }));
}

const PAGE = 1000;

export async function getCatalogue(shopId: Uuid): Promise<CatalogueItem[]> {
  const items: CatalogueItem[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('shop_products')
      .select('*, products(*)')
      .eq('shop_id', shopId)
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw toDbError(error);
    for (const row of data as ShopProductWithProduct[]) {
      const item = toCatalogueItem(row);
      if (item) items.push(item);
    }
    if (data.length < PAGE) break;
  }
  return items;
}

/** The signed-in caller's profile row, or null when there is none. */
export async function getMyProfile(): Promise<Profile | null> {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError) throw toDbError(authError);
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('user_id', auth.user.id)
    .maybeSingle();
  if (error) throw toDbError(error);
  return data ? toProfile(data) : null;
}

/**
 * Generic RPC call. The RPCs arrive in Wave 2 and database.types.ts has no Functions yet,
 * so the client call is cast here, once.
 */
export async function callRpc<N extends ClientRpcName>(
  name: N,
  args: ClientRpcArgs<N>,
): Promise<ClientRpcReturns<N>> {
  const rpc = supabase.rpc as unknown as (
    fn: string,
    a: unknown,
  ) => PromiseLike<{ data: unknown; error: PgErrorLike | null }>;
  const { data, error } = await rpc.call(supabase, name, args);
  if (error) throw toDbError(error);
  return data as ClientRpcReturns<N>;
}

export const closeBill = (args: RpcArgs<'close_bill'>) => callRpc('close_bill', args);
export const markBillPaid = (args: RpcArgs<'mark_bill_paid'>) => callRpc('mark_bill_paid', args);
export const placeOrder = (args: RpcArgs<'place_order'>) => callRpc('place_order', args);
export const markOrderReady = (args: RpcArgs<'mark_order_ready'>) =>
  callRpc('mark_order_ready', args);
export const pickupOrder = (args: RpcArgs<'pickup_order'>) => callRpc('pickup_order', args);
export const upsertAlias = (args: RpcArgs<'upsert_alias'>) => callRpc('upsert_alias', args);
export const getSubstitutes = (args: RpcArgs<'get_substitutes'>) =>
  callRpc('get_substitutes', args);
/** Owner: receive (delta > 0) or correct (delta < 0) stock of one item. Returns the new stock. */
export const adjustStock = (args: ClientRpcArgs<'adjust_stock'>) => callRpc('adjust_stock', args);
/** Owner: everything the morning briefing card needs, in one call. */
export const setPrice = (args: ClientRpcArgs<'set_price'>) => callRpc('set_price', args);

export interface StockLogEntry {
  id: Uuid;
  shop_product_id: Uuid;
  name: string;
  delta: number;
  type: string;
  note: string | null;
  bill_no: number | null;
  created_at: string;
}

/** Today's stock movements (receipts, corrections, sales), newest first. Owner only under RLS. */
export async function getStockLog(shopId: Uuid, limit = 20): Promise<StockLogEntry[]> {
  const { data, error } = await supabase
    .from('stock_movements')
    .select(
      'id, shop_product_id, delta, type, note, created_at, shop_products(products(name)), bills(bill_no)',
    )
    .eq('shop_id', shopId)
    .gte('created_at', istMidnightIso())
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw toDbError(error);
  return data.map((m) => {
    const sp = m.shop_products as unknown as { products: { name: string } | null } | null;
    const bill = m.bills as unknown as { bill_no: number } | null;
    return {
      id: m.id,
      shop_product_id: m.shop_product_id,
      name: sp?.products?.name ?? 'Item',
      delta: Number(m.delta),
      type: m.type,
      note: m.note,
      bill_no: bill?.bill_no ?? null,
      created_at: m.created_at,
    };
  });
}

export const getBriefing = (args: ClientRpcArgs<'get_briefing'>) => callRpc('get_briefing', args);
