import type { SeedShopProduct } from './types.ts';

/**
 * Demo expiry dates for perishables (round 4), relative to the day the seed runs.
 * Each demo shop gets 8 dated items: 2 already past or today, 3 within 3 days, 3 within 7 days.
 * Candidates are tried in order and an item the shop does not stock (or has at 0) is skipped,
 * so every shop still gets 8 even though the hero out-of-stock items differ per shop.
 * Days relative to today (IST): -1, 0 | 1, 2, 3 | 5, 6, 7.
 */
export const EXPIRY_OFFSETS = [-1, 0, 1, 2, 3, 5, 6, 7] as const;

/** Perishables in the order they are given dates. The first ones carry the briefing line
 *  ("Aavin milk today, bread tomorrow…"). */
export const EXPIRY_CANDIDATES = [
  'amul-paneer-200g',
  'aavin-milk-500ml',
  'modern-bread-400g',
  'aavin-curd-500g',
  'amul-butter-100g',
  'aavin-milk-1l',
  'amul-masti-dahi-400g',
  'amul-taaza-500ml',
  'aavin-butter-100g',
  'amul-gold-500ml',
  'amul-cheese-slices-200g',
] as const;

export interface SeedExpiry {
  shop_id: string;
  sku: string;
  /** YYYY-MM-DD */
  expires_on: string;
}

/** YYYY-MM-DD plus n days (calendar arithmetic in UTC, no time-zone drift). */
export function addDaysIso(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Expiry rows for the given shop rows. `today` is the IST calendar day (YYYY-MM-DD). */
export function buildExpiries(rows: SeedShopProduct[], today: string): SeedExpiry[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`bad day: ${today}`);
  const out: SeedExpiry[] = [];
  const shops = [...new Set(rows.map((r) => r.shop_id))];
  for (const shopId of shops) {
    const stocked = new Set(rows.filter((r) => r.shop_id === shopId && r.stock > 0).map((r) => r.sku));
    let i = 0;
    for (const sku of EXPIRY_CANDIDATES) {
      if (i >= EXPIRY_OFFSETS.length) break;
      if (!stocked.has(sku)) continue;
      out.push({ shop_id: shopId, sku, expires_on: addDaysIso(today, EXPIRY_OFFSETS[i]!) });
      i++;
    }
  }
  return out;
}
