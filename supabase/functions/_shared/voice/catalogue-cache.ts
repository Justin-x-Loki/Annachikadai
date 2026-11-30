// Per-shop catalogue + alias loader with a module-scope cache (60 s TTL). Warm isolates reuse it.
// All reads go through the caller's supabase client, so RLS applies.
import type { SupabaseClient } from '@supabase/supabase-js';

import type { Alias, CatalogueItem, Language, Unit } from '../contracts/types.ts';

export const CATALOGUE_TTL_MS = 60_000;
const PAGE = 1000;

export interface ShopCatalogue {
  catalogue: CatalogueItem[];
  aliases: Alias[];
  /** Distinct brand names, for Sarvam keyterms. */
  brands: string[];
  byId: Map<string, CatalogueItem>;
  loadedAt: number;
}

const cache = new Map<string, ShopCatalogue>();
const inflight = new Map<string, Promise<ShopCatalogue>>();

export function clearCatalogueCache(): void {
  cache.clear();
  inflight.clear();
}

/** Synchronous look at the cache: lets STT use keyterms only when the catalogue is already warm. */
export function peekCatalogue(shopId: string, now = Date.now()): ShopCatalogue | null {
  const hit = cache.get(shopId);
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
  };
}

export const SHOP_PRODUCT_SELECT =
  'id, product_id, price_paise, stock, reorder_level, products!inner(sku, name, brand, category, pack_size, unit, is_loose, mrp_paise)';

async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

async function fetchShop(client: SupabaseClient, shopId: string): Promise<ShopCatalogue> {
  const [rows, aliasRows] = await Promise.all([
    fetchAll<ShopProductRow>((a, b) =>
      client.from('shop_products').select(SHOP_PRODUCT_SELECT).eq('shop_id', shopId).order('id').range(a, b),
    ),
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

export async function loadCatalogue(client: SupabaseClient, shopId: string, now = Date.now()): Promise<ShopCatalogue> {
  const hit = peekCatalogue(shopId, now);
  if (hit) return hit;
  const pending = inflight.get(shopId);
  if (pending) return pending;
  const p = fetchShop(client, shopId)
    .then((c) => {
      cache.set(shopId, c);
      return c;
    })
    .finally(() => inflight.delete(shopId));
  inflight.set(shopId, p);
  return p;
}
