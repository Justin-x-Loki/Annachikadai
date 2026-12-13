import { describe, expect, it } from 'vitest';

import {
  DEMO_SHOP_IDS,
  FESTIVAL_UPLIFT,
  HERO_LOW_STOCK,
  HISTORY_DAYS,
  PRODUCTS,
  addDays,
  buildSalesHistory,
  buildShopProducts,
  buildYesterdayBills,
  dailyQty,
  historyDays,
  inPongalWindow,
} from '../index.ts';

const TODAY = '2026-12-09';
const bySku = new Map(PRODUCTS.map((p) => [p.sku, p]));
const shopProducts = buildShopProducts();
const history = buildSalesHistory(TODAY);

const range = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
const PONGAL_2026 = range('2026-01-10', '2026-01-16');
/** The "normal fortnight" get_briefing compares with: days 28..15 before the window starts. */
const NORMAL_FORTNIGHT = range('2025-12-13', '2025-12-26');

function total(shopId: string, sku: string, days: string[]): number {
  const set = new Set(days);
  return history.filter((r) => r.shop_id === shopId && r.sku === sku && set.has(r.day)).reduce((s, r) => s + r.qty, 0);
}
const uplift = (shopId: string, sku: string) =>
  total(shopId, sku, PONGAL_2026) / PONGAL_2026.length / (total(shopId, sku, NORMAL_FORTNIGHT) / NORMAL_FORTNIGHT.length);

describe('sales history generator', () => {
  it('covers exactly the last 400 days, ending yesterday', () => {
    const days = historyDays(TODAY);
    expect(days).toHaveLength(HISTORY_DAYS);
    expect(days[0]).toBe('2025-11-04');
    expect(days.at(-1)).toBe('2026-12-08');
    const seen = new Set(history.map((r) => r.day));
    expect([...seen].every((d) => d >= days[0]! && d <= days.at(-1)!)).toBe(true);
    expect(seen.size).toBe(HISTORY_DAYS);
    // The whole comparison (window + normal fortnight) is inside the range on finale day too.
    expect(historyDays('2026-12-13')[0]! <= NORMAL_FORTNIGHT[0]!).toBe(true);
  });

  it('is deterministic and independent of the day it is generated on', () => {
    expect(buildSalesHistory(TODAY)).toEqual(history);
    const later = buildSalesHistory('2026-12-13');
    const key = (r: { shop_id: string; sku: string; day: string }) => `${r.shop_id}|${r.sku}|${r.day}`;
    const before = new Map(history.map((r) => [key(r), r.qty]));
    const shared = later.filter((r) => before.has(key(r)));
    expect(shared.length).toBeGreaterThan(100_000);
    expect(shared.every((r) => before.get(key(r)) === r.qty)).toBe(true);
  });

  it('only has stocked products, positive quantities, whole packs and quarter-kilo steps', () => {
    const stocked = new Set(shopProducts.map((r) => `${r.shop_id}|${r.sku}`));
    const keys = new Set<string>();
    for (const r of history) {
      expect(stocked.has(`${r.shop_id}|${r.sku}`)).toBe(true);
      expect(r.qty).toBeGreaterThan(0);
      const p = bySku.get(r.sku)!;
      expect(Number.isInteger(p.is_loose ? r.qty * 4 : r.qty)).toBe(true);
      keys.add(`${r.shop_id}|${r.sku}|${r.day}`);
    }
    expect(keys.size).toBe(history.length); // one row per shop, product and day
  });

  it('has the Pongal basket in the catalogue and stocked in every demo shop', () => {
    for (const sku of Object.keys(FESTIVAL_UPLIFT)) {
      expect(bySku.has(sku), sku).toBe(true);
      for (const shop of DEMO_SHOP_IDS) {
        expect(shopProducts.some((r) => r.shop_id === shop && r.sku === sku), `${shop} ${sku}`).toBe(true);
      }
    }
    for (const sku of ['jaggery-loose', 'cashew-loose', 'moong-dal-loose', 'rice-ponni-loose', 'sugar-loose']) {
      expect(sku in FESTIVAL_UPLIFT).toBe(true);
    }
    expect(Object.keys(FESTIVAL_UPLIFT).some((s) => s.includes('ghee'))).toBe(true);
    expect(Object.keys(FESTIVAL_UPLIFT).some((s) => bySku.get(s)!.category === 'oil')).toBe(true);
  });

  it('shows a Pongal spike of at least 2x the normal fortnight for every basket product', () => {
    expect(PONGAL_2026.every(inPongalWindow)).toBe(true);
    expect(inPongalWindow('2026-01-09') || inPongalWindow('2026-01-17') || inPongalWindow('2026-02-12')).toBe(false);
    for (const shop of DEMO_SHOP_IDS) {
      for (const sku of Object.keys(FESTIVAL_UPLIFT)) {
        expect(uplift(shop, sku), `${shop} ${sku}`).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('jaggery sells about 3x in the Pongal window', () => {
    for (const shop of DEMO_SHOP_IDS) {
      const u = uplift(shop, 'jaggery-loose');
      expect(Math.round(u * 2) / 2, `${shop} ${u}`).toBe(3);
    }
  });

  it('shows no spike for products outside the basket', () => {
    for (const shop of DEMO_SHOP_IDS) {
      for (const sku of ['surf-excel-500g', 'parle-g-130g', 'toor-dal-loose', 'atta-loose', 'aavin-milk-500ml']) {
        expect(uplift(shop, sku), `${shop} ${sku}`).toBeLessThan(1.5);
      }
    }
  });

  it('leaves Mylapore and T. Nagar low on jaggery, far below last year\'s Pongal week', () => {
    for (const shop of [DEMO_SHOP_IDS[0], DEMO_SHOP_IDS[1]]) {
      const row = shopProducts.find((r) => r.shop_id === shop && r.sku === 'jaggery-loose')!;
      expect(row.stock).toBe(HERO_LOW_STOCK[shop]!['jaggery-loose']);
      expect(row.stock).toBeGreaterThan(0);
      expect(row.stock).toBeLessThanOrEqual(row.reorder_level);
      expect(total(shop, 'jaggery-loose', PONGAL_2026)).toBeGreaterThan(row.stock * 5);
    }
    expect(shopProducts.find((r) => r.shop_id === DEMO_SHOP_IDS[0] && r.sku === 'jaggery-loose')!.stock).toBe(4);
  });
});

describe('simulated bills for yesterday', () => {
  const day = addDays(TODAY, -1);
  const shop = DEMO_SHOP_IDS[0];
  const bills = buildYesterdayBills(shop, day);

  it('turns the whole day of history into 20-45 paid bills', () => {
    expect(bills.length).toBeGreaterThanOrEqual(20);
    expect(bills.length).toBeLessThanOrEqual(45);
    expect(buildYesterdayBills(shop, day)).toEqual(bills);
    const sold = new Map<string, number>();
    for (const b of bills) {
      expect(b.lines.length).toBeGreaterThan(0);
      expect(b.bill_no).toBeGreaterThanOrEqual(1);
      expect(b.bill_no).toBeLessThanOrEqual(5);
      expect(b.client_bill_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(b.created_at.slice(0, 10)).toBe(day);
      expect(b.total_paise).toBe(b.lines.reduce((s, l) => s + l.amount_paise, 0));
      for (const l of b.lines) {
        expect(l.qty).toBeGreaterThan(0);
        expect(l.amount_paise).toBe(Math.round(l.qty * l.rate_paise));
        expect(['kg', 'l', 'pcs']).toContain(l.unit);
        sold.set(l.sku, (sold.get(l.sku) ?? 0) + l.qty);
      }
    }
    expect(new Set(bills.map((b) => b.client_bill_id)).size).toBe(bills.length);
    for (const sp of shopProducts.filter((r) => r.shop_id === shop)) {
      const want = dailyQty(shop, bySku.get(sp.sku)!, day);
      expect(sold.get(sp.sku) ?? 0, sp.sku).toBeCloseTo(want, 6);
    }
  });
});
