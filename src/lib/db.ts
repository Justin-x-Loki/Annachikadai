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

import { type DayBill, type DayBillItem, istDayRangeIso } from './billDay.ts';
import type { Database } from './database.types.ts';
import type {
  ClientRpcArgs,
  ClientRpcName,
  ClientRpcReturns,
  CreatedProduct,
  DeletedBill,
  EditedBill,
  ExpiringItem,
  ExpiryChange,
  GtinChange,
  PriceChange,
  StockAdjustment,
} from './rpcTypes.ts';
import { supabase } from './supabase.ts';

type ProductRow = Database['public']['Tables']['products']['Row'];
type ShopProductRow = Database['public']['Tables']['shop_products']['Row'];
type ShopRow = Database['public']['Tables']['shops']['Row'];
type ProfileRow = Database['public']['Tables']['profiles']['Row'];

/** The owner's shop: the shared Shop plus the round-4 settings (0015). Null on an older database. */
export interface OwnerShop extends Shop {
  ui_language: Language | null;
  onboarded_at: string | null;
  /** False on a database without migration 0015: no first-run screen, settings cannot be saved. */
  settings_available: boolean;
}

/**
 * A catalogue item with its nearest expiry (0016); null when not tracked. 0021: how much of the
 * stock carries that date, and the next later date (null: unknown or none).
 */
export type StockCatalogueItem = CatalogueItem & {
  expires_on: string | null;
  expiry_qty: number | null;
  next_expires_on: string | null;
  /** products.sku (already in `products(*)`); optional so hand-built rows need not carry it. */
  sku?: string | null;
};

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
    // 0019; undefined on an older database.
    gtin: (p as { gtin?: string | null }).gtin ?? null,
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

const UI_LANGS: readonly Language[] = ['ta', 'hi', 'en'];

/** Shop row to OwnerShop. Missing columns (database without 0015) read as null. */
export function toOwnerShop(row: Partial<ShopRow> & ShopRowBase): OwnerShop {
  const lang = row.ui_language ?? null;
  return {
    ...toShop(row as ShopRow),
    ui_language: lang && (UI_LANGS as string[]).includes(lang) ? (lang as Language) : null,
    onboarded_at: row.onboarded_at ?? null,
    settings_available: 'ui_language' in row,
  };
}
type ShopRowBase = Pick<ShopRow, 'id' | 'name' | 'area' | 'upi_vpa' | 'languages' | 'is_test'>;

/** CatalogueItem plus the expiry fields (missing column = null). */
export function toStockCatalogueItem(row: ShopProductWithProduct): StockCatalogueItem | null {
  const item = toCatalogueItem(row);
  if (!item) return null;
  return {
    ...item,
    expires_on: row.expires_on ?? null,
    expiry_qty: row.expiry_qty == null ? null : Number(row.expiry_qty),
    next_expires_on: row.next_expires_on ?? null,
    sku: row.products?.sku ?? null,
  };
}

export function toProfile(row: ProfileRow): Profile {
  return {
    user_id: row.user_id,
    role: row.role as Role,
    shop_id: row.shop_id,
    // 0023; undefined on an older database.
    distributor_id: (row as { distributor_id?: string | null }).distributor_id ?? null,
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

export async function getShop(id: Uuid): Promise<OwnerShop | null> {
  const { data, error } = await supabase.from('shops').select('*').eq('id', id).maybeSingle();
  if (error) throw toDbError(error);
  return data ? toOwnerShop(data) : null;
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

const DAY_BILL_COLS =
  'id, bill_no, status, total_paise, payment_mode, created_at, paid_at, ' +
  'bill_items(shop_product_id, name, qty, unit, rate_paise, amount_paise)';

interface DayBillRow {
  id: string;
  invoice_no?: number | null;
  bill_no: number;
  status: string;
  total_paise: number;
  payment_mode: string | null;
  created_at: string;
  paid_at: string | null;
  bill_items: DayBillItem[] | null;
}

/** Closed bills of one India calendar day (YYYY-MM-DD) with all their lines, newest first. */
export async function getBillsForDay(shopId: Uuid, ymd: string): Promise<DayBill[]> {
  const { from, to } = istDayRangeIso(ymd);
  const fetchAll = async (withInvoiceNo: boolean): Promise<DayBillRow[]> => {
    const rows: DayBillRow[] = [];
    for (let at = 0; ; at += PAGE) {
      const { data, error } = await supabase
        .from('bills')
        .select(withInvoiceNo ? `invoice_no, ${DAY_BILL_COLS}` : DAY_BILL_COLS)
        .eq('shop_id', shopId)
        .gte('created_at', from)
        .lt('created_at', to)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .order('id', { referencedTable: 'bill_items', ascending: true })
        .range(at, at + PAGE - 1);
      if (error) throw toDbError(error);
      const page = data as unknown as DayBillRow[];
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    return rows;
  };
  let rows: DayBillRow[];
  try {
    rows = await fetchAll(true);
  } catch (e) {
    // A database without migration 0020 has no invoice_no column.
    if (!(e instanceof DbError) || e.code !== '42703') throw e;
    rows = await fetchAll(false);
  }
  return rows.map((b) => ({
    id: b.id,
    invoice_no: b.invoice_no ?? null,
    bill_no: b.bill_no,
    status: b.status,
    total_paise: b.total_paise,
    payment_mode: b.payment_mode,
    created_at: b.created_at,
    paid_at: b.paid_at,
    items: (b.bill_items ?? []).map((i) => ({
      shop_product_id: i.shop_product_id,
      name: i.name,
      qty: Number(i.qty),
      unit: i.unit,
      rate_paise: i.rate_paise,
      amount_paise: i.amount_paise,
    })),
  }));
}

export async function getCatalogue(shopId: Uuid): Promise<StockCatalogueItem[]> {
  const items: StockCatalogueItem[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('shop_products')
      .select('*, products(*)')
      .eq('shop_id', shopId)
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw toDbError(error);
    for (const row of data as ShopProductWithProduct[]) {
      const item = toStockCatalogueItem(row);
      if (item) items.push(item);
    }
    if (data.length < PAGE) break;
  }
  return items;
}

/**
 * Customer: products in the signed-in customer's own past orders (any shop), newest first.
 * RLS (0003) limits customer_orders to the caller's own; cancelled orders are left out.
 */
export async function getMyPastPurchases(
  limit = 40,
): Promise<{ product_id: Uuid; ordered_at: string }[]> {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError) throw toDbError(authError);
  const { data, error } = await supabase
    .from('customer_orders')
    .select('created_at, status, customer_order_items(shop_products(product_id))')
    .eq('customer_id', auth.user.id)
    .neq('status', 'cancelled')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw toDbError(error);
  type Row = {
    created_at: string;
    customer_order_items: { shop_products: { product_id: string } | null }[] | null;
  };
  const out: { product_id: Uuid; ordered_at: string }[] = [];
  for (const o of data as unknown as Row[]) {
    for (const i of o.customer_order_items ?? []) {
      if (i.shop_products?.product_id) {
        out.push({ product_id: i.shop_products.product_id, ordered_at: o.created_at });
      }
    }
  }
  return out;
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

/** An RPC outside ClientRpcFunctions (distributor mode, 0023: see supplyDb.ts). */
export async function callUntypedRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const rpc = supabase.rpc as unknown as (
    fn: string,
    a: unknown,
  ) => PromiseLike<{ data: unknown; error: PgErrorLike | null }>;
  const { data, error } = await rpc.call(supabase, name, args);
  if (error) throw toDbError(error);
  return data as T;
}

/** Wraps a PostgREST error as a DbError (for modules with their own queries). */
export function asDbError(error: PgErrorLike): DbError {
  return toDbError(error);
}

export const closeBill = (args: RpcArgs<'close_bill'>) => callRpc('close_bill', args);
export const markBillPaid = (args: RpcArgs<'mark_bill_paid'>) => callRpc('mark_bill_paid', args);
/** Owner: change a closed bill's items, quantities and payment mode (0022). */
export const editBill = (args: ClientRpcArgs<'edit_bill'>): Promise<EditedBill> =>
  callRpc('edit_bill', args);
/** Owner: delete a closed bill and put its stock back (0022). */
export const deleteBill = (args: ClientRpcArgs<'delete_bill'>): Promise<DeletedBill> =>
  callRpc('delete_bill', args);
export const placeOrder = (args: RpcArgs<'place_order'>) => callRpc('place_order', args);
export const markOrderReady = (args: RpcArgs<'mark_order_ready'>) =>
  callRpc('mark_order_ready', args);
export const pickupOrder = (args: RpcArgs<'pickup_order'>) => callRpc('pickup_order', args);
export const upsertAlias = (args: RpcArgs<'upsert_alias'>) => callRpc('upsert_alias', args);
export const getSubstitutes = (args: RpcArgs<'get_substitutes'>) =>
  callRpc('get_substitutes', args);
/**
 * Owner: receive (delta > 0) or correct (delta < 0) stock of one item. Returns the new stock.
 * `p_expires_on` (YYYY-MM-DD, receipts only) needs migration 0016; when it is left out (or
 * undefined) the 0010 three-argument form is called, which every database has.
 */
export const adjustStock = (args: ClientRpcArgs<'adjust_stock'>): Promise<StockAdjustment> => {
  const { p_expires_on, ...rest } = args;
  return p_expires_on === undefined
    ? callRpc('adjust_stock', rest)
    : callRpc('adjust_stock', { ...rest, p_expires_on });
};
/** Owner: new selling price. `above_mrp` (0018) is true when a pack now costs more than its MRP. */
export const setPrice = (args: ClientRpcArgs<'set_price'>): Promise<PriceChange> =>
  callRpc('set_price', args);
/** Owner: set (YYYY-MM-DD) or clear (null) an item's nearest expiry (0016). */
export const setExpiry = (args: ClientRpcArgs<'set_expiry'>): Promise<ExpiryChange> =>
  callRpc('set_expiry', args);
/** Owner: items with stock that expire within `days` (default 7), past ones included (0016). */
export const getExpiring = (days = 7): Promise<ExpiringItem[]> =>
  callRpc('get_expiring', { p_days: days });
/** Owner: change language / UPI ID / shop name; omitted fields stay as they are (0015). */
export async function updateShopSettings(input: {
  ui_language?: Language;
  upi_vpa?: string;
  name?: string;
}): Promise<OwnerShop> {
  const row = await callRpc('update_shop_settings', {
    p_ui_language: input.ui_language ?? null,
    p_upi_vpa: input.upi_vpa ?? null,
    p_name: input.name ?? null,
  });
  return toOwnerShop(row as unknown as ShopRow);
}

export interface NewProductInput {
  name: string;
  brand?: string | null;
  category?: string | null;
  /** Pack goods: the pack size in `unit` (e.g. 500 with 'g'). Ignored for loose goods. */
  pack_size?: number | null;
  unit: Unit;
  is_loose: boolean;
  /** Printed MRP in paise; null = same as the price. */
  mrp_paise?: number | null;
  price_paise: number;
  /** Opening stock: packs, or kg / l for loose goods. */
  qty: number;
  /** YYYY-MM-DD nearest expiry of the opening stock. */
  expiry?: string | null;
  /** Barcode seen by the camera (0019). Sent only when set, so older databases still work. */
  gtin?: string | null;
}

/** Owner: add a new item to the shop (0017). `created: false` = it was already there, unchanged. */
export const createProduct = (p: NewProductInput): Promise<CreatedProduct> =>
  callRpc('create_product', {
    p_name: p.name,
    p_brand: p.brand ?? null,
    p_category: p.category ?? null,
    p_pack_size: p.is_loose ? null : (p.pack_size ?? null),
    p_unit: p.unit,
    p_is_loose: p.is_loose,
    p_mrp_paise: p.mrp_paise ?? null,
    p_price_paise: p.price_paise,
    p_qty: p.qty,
    p_expiry: p.expiry ?? null,
    ...(p.gtin ? { p_gtin: p.gtin } : {}),
  });

/** Owner: attach a barcode to an item the shop already sells, only when it has none (0019). */
export const setProductGtin = (shopProductId: Uuid, gtin: string): Promise<GtinChange> =>
  callRpc('set_product_gtin', { p_shop_product_id: shopProductId, p_gtin: gtin });

/**
 * Customer: every shop's offer for one product with stock above zero (shop_products and shops are
 * readable by every signed-in user, 0003). Expiry and test shops are filtered by the caller.
 */
export async function getProductOffers(productId: Uuid): Promise<
  {
    shop_id: Uuid;
    shop_name: string;
    area: string | null;
    is_test: boolean;
    price_paise: number;
    stock: number;
    expires_on: string | null;
    expiry_qty: number | null;
  }[]
> {
  const { data, error } = await supabase
    .from('shop_products')
    .select('shop_id, price_paise, stock, expires_on, expiry_qty, shops(name, area, is_test)')
    .eq('product_id', productId)
    .gt('stock', 0)
    .limit(50);
  if (error) throw toDbError(error);
  type Row = {
    shop_id: string;
    price_paise: number;
    stock: number | string;
    expires_on: string | null;
    expiry_qty: number | string | null;
    shops: { name: string; area: string | null; is_test: boolean } | null;
  };
  return (data as unknown as Row[])
    .filter((r) => r.shops)
    .map((r) => ({
      shop_id: r.shop_id,
      shop_name: r.shops!.name,
      area: r.shops!.area,
      is_test: r.shops!.is_test,
      price_paise: r.price_paise,
      stock: Number(r.stock),
      expires_on: r.expires_on ?? null,
      expiry_qty: r.expiry_qty == null ? null : Number(r.expiry_qty),
    }));
}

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

export interface FestivalRow {
  name: string;
  name_ta: string | null;
  name_hi: string | null;
  festival_date: string;
}

/** The earliest festival on or after `today` (YYYY-MM-DD), or null. Everyone signed in may read (0011). */
export async function getNextFestival(today: string): Promise<FestivalRow | null> {
  const { data, error } = await (
    supabase as unknown as {
      from(t: 'festivals'): {
        select(c: string): {
          gte(
            c: string,
            v: string,
          ): {
            order(
              c: string,
              o: { ascending: boolean },
            ): {
              limit(
                n: number,
              ): PromiseLike<{ data: FestivalRow[] | null; error: PgErrorLike | null }>;
            };
          };
        };
      };
    }
  )
    .from('festivals')
    .select('name, name_ta, name_hi, festival_date')
    .gte('festival_date', today)
    .order('festival_date', { ascending: true })
    .limit(1);
  if (error) throw toDbError(error);
  return data?.[0] ?? null;
}
