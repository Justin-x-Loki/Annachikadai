// Per-shop catalogue + alias loader with a module-scope cache (60 s TTL). Warm isolates reuse it.
// All reads go through the caller's supabase client, so RLS applies.
import type { SupabaseClient } from '@supabase/supabase-js';

import type { Alias, CatalogueItem, Language, Unit } from '../contracts/types.ts';

export const CATALOGUE_TTL_MS = 60_000;
/**
 * The app's `catalogue_changed_at` is a device clock, this module's is the server's. A change less
 * than this long before the copy was read still refetches once, so a device clock that runs behind is
 * covered; a clock that runs ahead refetches once per value, not on every request (`covers`).
 */
export const CLOCK_SKEW_MS = 60_000;
const PAGE = 1000;

export interface ShopCatalogue {
  catalogue: CatalogueItem[];
  aliases: Alias[];
  /** Distinct brand names, for Sarvam keyterms. */
  brands: string[];
  byId: Map<string, CatalogueItem>;
  loadedAt: number;
}

/** When a read of the shop started, and the `catalogue_changed_at` values known by then: the copy has those changes. */
interface ReadInfo {
  startedAt: number;
  covers: readonly number[];
}
const cache = new Map<string, ReadInfo & { shop: ShopCatalogue }>();
const inflight = new Map<string, ReadInfo & { promise: Promise<ShopCatalogue> }>();
const MAX_COVERS = 50;

/** Does a read include the change the app made at `changedAt`? */
function includes(read: ReadInfo, changedAt: number | undefined): boolean {
  return changedAt === undefined || read.covers.includes(changedAt) || changedAt + CLOCK_SKEW_MS <= read.startedAt;
}

export function clearCatalogueCache(): void {
  cache.clear();
  inflight.clear();
}

/** Synchronous look at the cache: lets STT use keyterms only when the catalogue is already warm. */
export function peekCatalogue(shopId: string, now = Date.now()): ShopCatalogue | null {
  const hit = cache.get(shopId)?.shop;
  return hit && now - hit.loadedAt < CATALOGUE_TTL_MS ? hit : null;
}

interface ProductRow {
  sku: string;
  name: string;
  brand: string | null;
  category: string;
  pack_size: number | string | null;
  unit: Unit;
  is_loose: boolean;
  mrp_paise: number;
  /** Migration 0019; absent when the database is older (see shopProductSelect). */
  gtin?: string | null;
}
export interface ShopProductRow {
  id: string;
  product_id: string;
  price_paise: number;
  stock: number | string;
  reorder_level: number | string;
  products: ProductRow | ProductRow[] | null;
}

export function toCatalogueItem(r: ShopProductRow): CatalogueItem | null {
  const p = Array.isArray(r.products) ? r.products[0] : r.products;
  if (!p) return null;
  return {
    shop_product_id: r.id,
    product_id: r.product_id,
    name: p.name,
    brand: p.brand,
    category: p.category,
    pack_size: p.pack_size === null ? null : Number(p.pack_size),
    unit: p.unit,
    is_loose: p.is_loose,
    price_paise: r.price_paise,
    mrp_paise: p.mrp_paise,
    stock: Number(r.stock),
    reorder_level: Number(r.reorder_level),
    gtin: p.gtin ?? null,
  };
}

export const SHOP_PRODUCT_SELECT =
  'id, product_id, price_paise, stock, reorder_level, products!inner(sku, name, brand, category, pack_size, unit, is_loose, mrp_paise, gtin)';
/** The same select for a database without migration 0019 (no products.gtin). */
export const SHOP_PRODUCT_SELECT_NO_GTIN = SHOP_PRODUCT_SELECT.replace(', gtin)', ')');

let gtinColumn = true;
/** The select to use: with gtin unless this isolate has seen the column missing. */
export function shopProductSelect(): string {
  return gtinColumn ? SHOP_PRODUCT_SELECT : SHOP_PRODUCT_SELECT_NO_GTIN;
}
/** True for PostgREST's "column products.gtin does not exist" (function deployed before 0019). */
export function isMissingGtin(error: { message?: string; code?: string } | null | undefined): boolean {
  return !!error && /gtin/i.test(error.message ?? '') && (error.code === '42703' || /does not exist|could not find/i.test(error.message ?? ''));
}

async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw Object.assign(new Error(error.message), { code: (error as { code?: string }).code });
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

async function fetchProducts(client: SupabaseClient, shopId: string): Promise<ShopProductRow[]> {
  const page = (sel: string) => (a: number, b: number) => client.from('shop_products').select(sel).eq('shop_id', shopId).order('id').range(a, b) as unknown as PromiseLike<{ data: ShopProductRow[] | null; error: { message: string; code?: string } | null }>;
  try {
    return await fetchAll<ShopProductRow>(page(shopProductSelect()));
  } catch (e) {
    // Deployed before migration 0019: keep working without barcodes rather than failing every request.
    if (!gtinColumn || !isMissingGtin(e as { message?: string; code?: string })) throw e;
    gtinColumn = false;
    return fetchAll<ShopProductRow>(page(shopProductSelect()));
  }
}

async function fetchShop(client: SupabaseClient, shopId: string): Promise<ShopCatalogue> {
  const [rows, aliasRows] = await Promise.all([
    fetchProducts(client, shopId),
    fetchAll<{ id: string; phrase: string; language: string; product_id: string; shop_id: string | null }>((a, b) =>
      client
        .from('aliases')
        .select('id, phrase, language, product_id, shop_id')
        .or(`shop_id.is.null,shop_id.eq.${shopId}`)
        .order('id')
        .range(a, b),
    ),
  ]);
  const catalogue = rows.map(toCatalogueItem).filter((x): x is CatalogueItem => x !== null);
  const aliases: Alias[] = aliasRows.map((r) => ({ ...r, language: r.language as Language }));
  const brands = [...new Set(catalogue.map((c) => c.brand).filter((b): b is string => !!b))];
  return {
    catalogue,
    aliases,
    brands,
    byId: new Map(catalogue.map((c) => [c.shop_product_id, c])),
    loadedAt: Date.now(),
  };
}

/**
 * The shop's catalogue: the cached copy while it is under 60 s old, unless the app changed something
 * after that copy was read (`changedAt`, the request's `catalogue_changed_at`).
 */
export async function loadCatalogue(client: SupabaseClient, shopId: string, changedAt?: number, now = Date.now()): Promise<ShopCatalogue> {
  const hit = peekCatalogue(shopId, now);
  const cached = cache.get(shopId);
  if (hit && cached && includes(cached, changedAt)) return hit;
  const pending = inflight.get(shopId);
  if (pending && includes(pending, changedAt)) return pending.promise;
  const known = pending?.covers ?? cached?.covers ?? [];
  const read: ReadInfo = { startedAt: now, covers: changedAt === undefined ? known : [...known, changedAt].slice(-MAX_COVERS) };
  const promise = fetchShop(client, shopId)
    .then((shop) => {
      // A slower read that started earlier never replaces a newer copy.
      if ((cache.get(shopId)?.startedAt ?? 0) <= read.startedAt) cache.set(shopId, { ...read, shop });
      return shop;
    })
    .finally(() => {
      if (inflight.get(shopId)?.promise === promise) inflight.delete(shopId);
    });
  inflight.set(shopId, { ...read, promise });
  return promise;
}

/**
 * The item of THIS shop with this barcode (canonical digits), or null. The cached catalogue first;
 * on a miss one fresh read, filtered by shop_id, so a barcode learned seconds ago (new item, or
 * set_product_gtin) is recognised at once. Never returns another shop's row.
 */
export async function findByGtin(client: SupabaseClient, shopId: string, gtin: string, cat: ShopCatalogue): Promise<CatalogueItem | null> {
  const hit = cat.catalogue.find((c) => c.gtin === gtin);
  if (hit) return hit;
  if (!gtinColumn) return null;
  try {
    const { data, error } = await client
      .from('shop_products')
      .select(`shop_id, ${SHOP_PRODUCT_SELECT}`)
      .eq('shop_id', shopId)
      .eq('products.gtin', gtin)
      .limit(1);
    if (error || !Array.isArray(data)) return null;
    for (const row of data as unknown as (ShopProductRow & { shop_id?: string })[]) {
      if (row.shop_id !== shopId) continue; // belt and braces on top of the filter and RLS
      const item = toCatalogueItem(row);
      if (item && item.gtin === gtin) return item;
    }
    return null;
  } catch {
    return null;
  }
}
