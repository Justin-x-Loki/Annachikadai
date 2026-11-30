import { describe, expect, it } from 'vitest';

import {
  ALIASES,
  DEMO_SHOP_IDS,
  DEMO_SHOPS,
  HERO_ZERO_STOCK,
  PRODUCTS,
  buildShopProducts,
} from '../index.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const bySku = new Map(PRODUCTS.map((p) => [p.sku, p]));
const shopProducts = buildShopProducts();

describe('seed data', () => {
  it('has the expected counts', () => {
    expect(DEMO_SHOPS).toHaveLength(3);
    expect(PRODUCTS.length).toBeGreaterThanOrEqual(140);
    expect(ALIASES.length).toBeGreaterThanOrEqual(300);
  });

  it('uses fixed, valid, distinct demo shop ids and non-test shops', () => {
    expect(DEMO_SHOPS.map((s) => s.id)).toEqual([...DEMO_SHOP_IDS]);
    for (const id of DEMO_SHOP_IDS) expect(id).toMatch(UUID_RE);
    expect(new Set(DEMO_SHOP_IDS).size).toBe(3);
    for (const s of DEMO_SHOPS) {
      expect(s.is_test).toBe(false);
      expect(s.upi_vpa).toMatch(/^[a-z0-9.]+@[a-z]+$/);
      expect(s.languages.length).toBeGreaterThan(0);
    }
  });

  it('has unique skus and satisfies the loose/pack constraint', () => {
    expect(bySku.size).toBe(PRODUCTS.length);
    for (const p of PRODUCTS) {
      expect(['kg', 'g', 'l', 'ml', 'pcs']).toContain(p.unit);
      expect(Number.isInteger(p.mrp_paise) && p.mrp_paise >= 0).toBe(true);
      if (p.is_loose) {
        expect(p.pack_size).toBeNull();
        expect(['kg', 'l']).toContain(p.unit);
      } else {
        expect(p.pack_size).not.toBeNull();
        expect(p.pack_size!).toBeGreaterThan(0);
      }
    }
  });

  it('resolves every alias sku and keeps phrases normalised', () => {
    const seen = new Set<string>();
    for (const a of ALIASES) {
      expect(bySku.has(a.sku), `${a.phrase} -> ${a.sku}`).toBe(true);
      expect(['ta', 'hi', 'en']).toContain(a.language);
      expect(a.phrase.length).toBeGreaterThan(0);
      expect(a.phrase).toBe(a.phrase.toLowerCase().trim());
      expect(a.phrase).not.toMatch(/\s{2,}/);
      expect(a.phrase).not.toMatch(/[^\p{L}\p{N} ]/u);
      const key = `${a.phrase}|${a.sku}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
    }
  });

  it('contains the required phrases and spike variants', () => {
    const phrases = new Set(ALIASES.map((a) => a.phrase));
    for (const p of [
      'fortune wala tel',
      'chhota surf',
      'laal parle',
      'rendu kilo sakkarai',
      'do kilo cheeni',
      'sakkarai',
      'cheeni',
      'chini',
      'tel',
      'ennai',
      'doodh',
      'paal',
      'atta',
      'arisi',
      'chawal',
      'paruppu',
      'dal',
      'surf',
      'parle',
      'maggi',
      'amul',
      'randu kilo sakare',
      'sakare',
      'cota surf',
      'maggie',
      'amul dud',
    ]) {
      expect(phrases.has(p), p).toBe(true);
    }
    const target = (phrase: string) => ALIASES.filter((a) => a.phrase === phrase).map((a) => a.sku);
    expect(target('chhota surf')).toEqual(['surf-excel-500g']);
    expect(target('fortune wala tel')).toEqual(['fortune-sunflower-1l']);
  });

  it('has Surf Excel in at least two pack sizes', () => {
    const surf = PRODUCTS.filter((p) => p.brand === 'Surf Excel');
    expect(new Set(surf.map((p) => `${p.pack_size}${p.unit}`)).size).toBeGreaterThanOrEqual(2);
  });

  it('keeps shop rows unique, deterministic and priced within +/-5% of MRP', () => {
    const keys = new Set(shopProducts.map((r) => `${r.shop_id}|${r.sku}`));
    expect(keys.size).toBe(shopProducts.length);
    expect(buildShopProducts()).toEqual(shopProducts);
    for (const id of DEMO_SHOP_IDS) {
      const n = shopProducts.filter((r) => r.shop_id === id).length;
      expect(n).toBeGreaterThan(PRODUCTS.length * 0.85);
    }
    for (const r of shopProducts) {
      const mrp = bySku.get(r.sku)!.mrp_paise;
      expect(r.price_paise).toBeGreaterThanOrEqual(Math.floor(mrp * 0.95));
      expect(r.price_paise).toBeLessThanOrEqual(Math.ceil(mrp * 1.05));
      expect(Number.isInteger(r.price_paise)).toBe(true);
      expect(r.stock).toBeGreaterThanOrEqual(0);
      expect(r.reorder_level).toBeGreaterThanOrEqual(0);
    }
  });

  it('has Fortune 1 L out of stock in T. Nagar with 2+ in-stock 1 L oil substitutes', () => {
    const shop2 = DEMO_SHOP_IDS[1];
    const fortune = shopProducts.find((r) => r.shop_id === shop2 && r.sku === 'fortune-sunflower-1l');
    expect(fortune?.stock).toBe(0);
    const subs = shopProducts.filter((r) => {
      const p = bySku.get(r.sku)!;
      return (
        r.shop_id === shop2 &&
        p.category === 'oil' &&
        p.unit === 'l' &&
        p.pack_size === 1 &&
        p.sku !== 'fortune-sunflower-1l' &&
        r.stock > 0
      );
    });
    expect(subs.length).toBeGreaterThanOrEqual(2);
  });

  it('applies every hero zero-stock entry', () => {
    for (const [shopId, skus] of Object.entries(HERO_ZERO_STOCK)) {
      for (const sku of skus) {
        const row = shopProducts.find((r) => r.shop_id === shopId && r.sku === sku);
        expect(row, `${shopId} ${sku}`).toBeDefined();
        expect(row!.stock).toBe(0);
      }
    }
  });
});
