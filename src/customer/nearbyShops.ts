// "In stock at …": other shops that have the same product with stock that can still be sold.
// Pure: no I/O.
import { freshStock } from '@shared/stock.ts';

export const NEARBY_MAX = 2;

export interface ShopOffer {
  shop_id: string;
  shop_name: string;
  area: string | null;
  is_test: boolean;
  price_paise: number;
  stock: number;
  expires_on: string | null;
  expiry_qty: number | null;
}

/** Other real shops with unexpired stock > 0, cheapest first (then by name), at most `max`. */
export function pickNearby(
  offers: readonly ShopOffer[],
  currentShopId: string,
  today: string,
  max = NEARBY_MAX,
): ShopOffer[] {
  return offers
    .filter((o) => o.shop_id !== currentShopId && !o.is_test && freshStock(o, today) > 0)
    .sort((a, b) => a.price_paise - b.price_paise || a.shop_name.localeCompare(b.shop_name))
    .slice(0, max);
}

/** "₹167" / "₹46.50". */
export function rupees(paise: number): string {
  const r = paise / 100;
  return `₹${Number.isInteger(r) ? r : r.toFixed(2)}`;
}
