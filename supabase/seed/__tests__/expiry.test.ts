import { describe, expect, it } from 'vitest';

import { DEMO_SHOP_IDS, PRODUCTS, addDaysIso, buildExpiries, buildShopProducts } from '../index.ts';
import type { SeedShopProduct } from '../index.ts';

const today = '2026-12-31';
const rows = buildShopProducts();
const daysFrom = (d: string) => Math.round((Date.parse(d) - Date.parse(today)) / 86_400_000);

describe('demo expiry dates', () => {
  it('adds days across month and year ends', () => {
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysIso('2027-03-01', -1)).toBe('2027-02-28');
    expect(addDaysIso('2026-12-10', 0)).toBe('2026-12-10');
  });

  it('gives every demo shop 8 dated perishables: 2 past/today, 3 in 3 days, 3 in 7 days', () => {
    const all = buildExpiries(rows, today);
    for (const shop of DEMO_SHOP_IDS) {
      const mine = all.filter((e) => e.shop_id === shop).map((e) => daysFrom(e.expires_on));
      expect(mine).toHaveLength(8);
      expect(mine.filter((d) => d <= 0)).toHaveLength(2);
      expect(mine.filter((d) => d >= 1 && d <= 3)).toHaveLength(3);
      expect(mine.filter((d) => d >= 4 && d <= 7)).toHaveLength(3);
      expect(mine.filter((d) => d < 0)).toHaveLength(1);
    }
  });

  it('only dates items the shop has in stock, each once, all known dairy/bakery skus', () => {
    const all = buildExpiries(rows, today);
    const keys = new Set(all.map((e) => `${e.shop_id}|${e.sku}`));
    expect(keys.size).toBe(all.length);
    const bySku = new Map(PRODUCTS.map((p) => [p.sku, p]));
    for (const e of all) {
      const r = rows.find((x) => x.shop_id === e.shop_id && x.sku === e.sku);
      expect(r && r.stock > 0, `${e.shop_id} ${e.sku}`).toBe(true);
      expect(['dairy', 'bakery']).toContain(bySku.get(e.sku)?.category);
    }
  });

  it('skips an out-of-stock candidate and moves on to the next one', () => {
    const shop = 's';
    const mk = (sku: string, stock: number): SeedShopProduct => ({
      shop_id: shop, sku, stock, price_paise: 100, reorder_level: 1,
    });
    const out = buildExpiries(
      [mk('amul-paneer-200g', 0), mk('aavin-milk-500ml', 4), mk('modern-bread-400g', 2)],
      '2026-12-10',
    );
    expect(out).toEqual([
      { shop_id: shop, sku: 'aavin-milk-500ml', expires_on: '2026-12-09' },
      { shop_id: shop, sku: 'modern-bread-400g', expires_on: '2026-12-10' },
    ]);
  });

  it('is deterministic for a day and rejects a malformed day', () => {
    expect(buildExpiries(rows, today)).toEqual(buildExpiries(rows, today));
    expect(() => buildExpiries(rows, '31-12-2026')).toThrow();
  });
});
