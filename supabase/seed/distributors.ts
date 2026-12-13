// Demo distributor (migration 0023): one Chennai wholesaler serving all three demo shops, with a
// price list below the shops' own rates (shops sell at 92..100% of MRP; loose goods at +/- 5%).
import { PRODUCTS } from './products.ts';
import { DEMO_SHOP_IDS } from './shops.ts';
import { hash32 } from './util.ts';

export const DEMO_DISTRIBUTOR_ID = 'd15e0001-0000-4000-8000-000000000001';

export const DEMO_DISTRIBUTOR = {
  id: DEMO_DISTRIBUTOR_ID,
  name: 'Chennai Wholesale Traders',
  area: 'Chennai South',
  phone: '+91 98400 00000',
  upi_vpa: 'demo.chennaiwholesale@okicici',
} as const;

/** Every demo shop buys from the demo distributor (its primary). */
export const DEMO_SHOP_DISTRIBUTORS = DEMO_SHOP_IDS.map((shop_id) => ({
  shop_id,
  distributor_id: DEMO_DISTRIBUTOR_ID,
  is_primary: true,
}));

/**
 * Buying price, deterministic per sku. Pack goods: MRP less 10..20%. Loose goods (no printed MRP,
 * `mrp_paise` is the area's going rate): 12..20% under it. Rounded to 50 paise, never below 50 paise.
 */
export function distributorPricePaise(sku: string, mrpPaise: number, isLoose: boolean): number {
  const h = hash32(`cost|${sku}`);
  const off = isLoose ? 0.12 + (h % 801) / 10000 : 0.1 + (h % 1001) / 10000;
  return Math.max(50, Math.round((mrpPaise * (1 - off)) / 50) * 50);
}

export interface SeedDistributorProduct {
  sku: string;
  price_paise: number;
}

export function buildDistributorProducts(): SeedDistributorProduct[] {
  return PRODUCTS.map((p) => ({ sku: p.sku, price_paise: distributorPricePaise(p.sku, p.mrp_paise, p.is_loose) }));
}
