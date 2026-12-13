import { PRODUCTS } from './products.ts';
import { DEMO_SHOP_IDS } from './shops.ts';
import type { SeedShopProduct } from './types.ts';
import { hash32 } from './util.ts';

/**
 * Hero items that are deliberately OUT OF STOCK (stock = 0) in a demo shop, for demos:
 * - T. Nagar (shop 2): Fortune Sunflower Oil 1 L is out while Gold Winner 1 L, Sundrop Heart 1 L,
 *   Saffola Gold 1 L, Fortune Rice Bran 1 L etc. are in stock -> substitute demo.
 *   Also Aachi Chicken Masala 100 g and Amul Butter 100 g.
 * - Mylapore (shop 1): Maggi Masala 70 g, Aavin Curd 500 g.
 * - Velachery (shop 3): Colgate Strong Teeth 100 g, Aavin Milk 1 L.
 */
export const HERO_ZERO_STOCK: Record<string, string[]> = {
  [DEMO_SHOP_IDS[0]]: ['maggi-masala-70g', 'aavin-curd-500g'],
  [DEMO_SHOP_IDS[1]]: ['fortune-sunflower-1l', 'aachi-chicken-masala-100g', 'amul-butter-100g'],
  [DEMO_SHOP_IDS[2]]: ['colgate-strong-teeth-100g', 'aavin-milk-1l'],
};

/**
 * Hero items that are deliberately LOW (at or below the reorder level) in a demo shop.
 * Jaggery is low in Mylapore and T. Nagar so the briefing's festival line has something to say:
 * "Pongal is in N days. Last year you sold 3x the jaggery. You have 4 kg."
 */
export const HERO_LOW_STOCK: Record<string, Record<string, number>> = {
  [DEMO_SHOP_IDS[0]]: { 'jaggery-loose': 4 },
  [DEMO_SHOP_IDS[1]]: { 'jaggery-loose': 3 },
};

/** Always stocked in every demo shop (demo flows depend on them). */
const ALWAYS_STOCKED = new Set<string>([
  // Pongal basket: the festival comparison in get_briefing needs these in every demo shop.
  'jaggery-loose',
  'cashew-loose',
  'moong-dal-loose',
  'aavin-ghee-200ml',
  'aavin-ghee-500ml',
  'fortune-sunflower-1l',
  'fortune-sunflower-5l',
  'gold-winner-1l',
  'sundrop-heart-1l',
  'saffola-gold-1l',
  'fortune-rice-bran-1l',
  'surf-excel-500g',
  'surf-excel-1kg',
  'parle-g-130g',
  'sugar-loose',
  'rice-ponni-loose',
  'toor-dal-loose',
  'aavin-milk-500ml',
  'maggi-masala-70g',
  'aachi-chicken-masala-100g',
  'amul-butter-100g',
  'aavin-curd-500g',
  'colgate-strong-teeth-100g',
  'aavin-milk-1l',
  'amul-taaza-500ml',
  // Dated perishables for the expiry demo (expiry.ts).
  'modern-bread-400g',
  'amul-paneer-200g',
]);

const RUPEE = 100;

/**
 * Shop rate in whole rupees, deterministic per shop and sku (round 3 audit 3.6).
 * - Pack goods: MRP x 0.92..1.00. A kirana never sells a packet above its printed MRP.
 * - Loose goods: reference rate +/- 5 percent. Loose sugar or dal has no printed MRP;
 *   `mrp_paise` is the area's going rate and shops sit a little either side of it.
 */
export function shopPricePaise(shopId: string, sku: string, mrpPaise: number, isLoose: boolean): number {
  const h = hash32(`price|${shopId}|${sku}`);
  if (isLoose) {
    const pct = ((h % 1001) - 500) / 10000; // -0.05 .. +0.05
    const lo = Math.ceil((mrpPaise * 0.95) / RUPEE) * RUPEE;
    const hi = Math.floor((mrpPaise * 1.05) / RUPEE) * RUPEE;
    const cand = Math.round((mrpPaise * (1 + pct)) / RUPEE) * RUPEE;
    // A band narrower than one rupee (very cheap goods) falls back to the nearest rupee.
    return lo > hi ? Math.max(RUPEE, Math.round(mrpPaise / RUPEE) * RUPEE) : Math.min(hi, Math.max(lo, cand));
  }
  const factor = 0.92 + (h % 801) / 10000; // 0.92 .. 1.00
  const hi = Math.floor(mrpPaise / RUPEE) * RUPEE;
  const lo = Math.ceil((mrpPaise * 0.92) / RUPEE) * RUPEE;
  // No whole rupee inside the band (a ₹5 or ₹10 pack): sell at MRP.
  if (lo > hi) return mrpPaise;
  const cand = Math.round((mrpPaise * factor) / RUPEE) * RUPEE;
  return Math.min(hi, Math.max(lo, cand));
}

export function buildShopProducts(): SeedShopProduct[] {
  const rows: SeedShopProduct[] = [];
  for (const shopId of DEMO_SHOP_IDS) {
    const zero = new Set(HERO_ZERO_STOCK[shopId] ?? []);
    const low = HERO_LOW_STOCK[shopId] ?? {};
    for (const p of PRODUCTS) {
      const notStocked = hash32(`range|${shopId}|${p.sku}`) % 100 < 8;
      if (notStocked && !ALWAYS_STOCKED.has(p.sku)) continue;
      const h = hash32(`stock|${shopId}|${p.sku}`);
      const stock = zero.has(p.sku) ? 0 : (low[p.sku] ?? (p.is_loose ? 15 + (h % 60) : 8 + (h % 45)));
      rows.push({
        shop_id: shopId,
        sku: p.sku,
        price_paise: shopPricePaise(shopId, p.sku, p.mrp_paise, p.is_loose),
        stock,
        reorder_level: p.is_loose ? 10 : 6,
      });
    }
  }
  return rows;
}
