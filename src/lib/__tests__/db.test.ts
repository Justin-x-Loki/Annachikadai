import { beforeAll, describe, expect, it } from 'vitest';

import type { ShopProductWithProduct } from '../db.ts';

let mod: typeof import('../db.ts');

beforeAll(async () => {
  // supabase.ts needs public env at import; the client is never used (no network).
  process.env.EXPO_PUBLIC_SUPABASE_URL ??= 'http://localhost:54321';
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??= 'test-key';
  mod = await import('../db.ts');
});

const row: ShopProductWithProduct = {
  id: 'sp-1',
  shop_id: 'shop-1',
  product_id: 'p-1',
  price_paise: 12500,
  stock: 7,
  reorder_level: 3,
  updated_at: '2026-01-01T00:00:00Z',
  expires_on: null,
  products: {
    id: 'p-1',
    sku: 'SKU1',
    name: 'Fortune Sunflower Oil 1 L',
    brand: 'Fortune',
    category: 'oil',
    pack_size: 1,
    unit: 'l',
    is_loose: false,
    mrp_paise: 13000,
    created_at: '2026-01-01T00:00:00Z',
    gtin: '8900000000012',
  },
};

describe('toCatalogueItem', () => {
  it('joins shop_products and products into the CatalogueItem shape', () => {
    expect(mod.toCatalogueItem(row)).toEqual({
      shop_product_id: 'sp-1',
      product_id: 'p-1',
      name: 'Fortune Sunflower Oil 1 L',
      brand: 'Fortune',
      category: 'oil',
      pack_size: 1,
      unit: 'l',
      is_loose: false,
      price_paise: 12500,
      mrp_paise: 13000,
      stock: 7,
      reorder_level: 3,
      gtin: '8900000000012',
    });
  });

  it('reads gtin as null on a database without migration 0019', () => {
    const { gtin: _g, ...old } = row.products!;
    expect(mod.toCatalogueItem({ ...row, products: old as typeof row.products })?.gtin).toBeNull();
  });

  it('returns null when the embedded product is missing', () => {
    expect(mod.toCatalogueItem({ ...row, products: null })).toBeNull();
  });
});

describe('DbError', () => {
  it('carries code and details', () => {
    const e = new mod.DbError('boom', '42501', 'nope');
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe('42501');
    expect(e.details).toBe('nope');
  });
});
