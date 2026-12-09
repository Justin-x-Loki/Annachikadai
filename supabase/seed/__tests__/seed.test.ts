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
      expect(a.phrase).not.toMatch(/[^\p{L}\p{M}\p{N} ]/u);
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

  it('keeps shop rows unique and deterministic', () => {
    const keys = new Set(shopProducts.map((r) => `${r.shop_id}|${r.sku}`));
    expect(keys.size).toBe(shopProducts.length);
    expect(buildShopProducts()).toEqual(shopProducts);
    for (const id of DEMO_SHOP_IDS) {
      const n = shopProducts.filter((r) => r.shop_id === id).length;
      expect(n).toBeGreaterThan(PRODUCTS.length * 0.85);
    }
    for (const r of shopProducts) {
      expect(r.stock).toBeGreaterThanOrEqual(0);
      expect(r.reorder_level).toBeGreaterThanOrEqual(0);
    }
  });

  it('prices pack goods at MRP x 0.92..1.00 and loose goods at the reference rate +/- 5%, in whole rupees', () => {
    let below = 0;
    for (const r of shopProducts) {
      const p = bySku.get(r.sku)!;
      const where = `${r.shop_id} ${r.sku} ${r.price_paise}`;
      expect(r.price_paise % 100, where).toBe(0);
      expect(r.price_paise, where).toBeGreaterThan(0);
      if (p.is_loose) {
        expect(r.price_paise, where).toBeGreaterThanOrEqual(p.mrp_paise * 0.95);
        expect(r.price_paise, where).toBeLessThanOrEqual(p.mrp_paise * 1.05);
      } else {
        // Demo fact: no packaged item is ever sold above its printed MRP.
        expect(r.price_paise, where).toBeLessThanOrEqual(p.mrp_paise);
        // Whole-rupee rounding may dip a few paise under 92% only when no rupee fits the band.
        expect(r.price_paise, where).toBeGreaterThanOrEqual(Math.min(p.mrp_paise, Math.ceil(p.mrp_paise * 0.92)));
        if (r.price_paise < p.mrp_paise) below++;
      }
    }
    // The rule must actually vary prices, not pin everything to MRP.
    expect(below).toBeGreaterThan(shopProducts.length * 0.4);
  });

  it('keeps the demo facts the script relies on', () => {
    const [mylapore, tnagar] = DEMO_SHOP_IDS;
    const row = (shop: string, sku: string) => {
      const r = shopProducts.find((x) => x.shop_id === shop && x.sku === sku);
      expect(r, `${shop} ${sku}`).toBeDefined();
      return r!;
    };
    // T. Nagar: Fortune Sunflower 1 L is out; the substitutes are on the shelf.
    expect(row(tnagar, 'fortune-sunflower-1l').stock).toBe(0);
    for (const sku of ['sundrop-heart-1l', 'fortune-rice-bran-1l', 'gold-winner-1l']) {
      expect(row(tnagar, sku).stock, sku).toBeGreaterThan(0);
    }
    // Mylapore: Maggi 70 g is out.
    expect(row(mylapore, 'maggi-masala-70g').stock).toBe(0);
    // Counter demo items are in stock in both demo shops.
    for (const shop of [mylapore, tnagar]) {
      for (const sku of ['sugar-loose', 'surf-excel-500g', 'surf-excel-1kg', 'parle-g-130g', 'fortune-rice-bran-1l']) {
        expect(row(shop, sku).stock, `${shop} ${sku}`).toBeGreaterThan(0);
      }
    }
    expect(row(mylapore, 'fortune-sunflower-1l').stock).toBeGreaterThan(0);
  });

  it('has the speech-recognition spellings heard in recordings as aliases', () => {
    const target = (phrase: string) => ALIASES.filter((a) => a.phrase === phrase).map((a) => a.sku);
    expect(target('parleji')).toEqual(['parle-g-130g']);
    expect(target('parle ji')).toEqual(['parle-g-130g']);
    expect(target('parlegi')).toEqual(['parle-g-130g']);
    expect(target('sarkkarai')).toEqual(['sugar-loose']);
    expect(target('achhota surf')).toEqual(['surf-excel-500g']);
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
