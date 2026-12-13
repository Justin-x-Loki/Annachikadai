// Festival basket: the next festival (within 45 days) and what homes usually buy for it, matched
// to this shop's catalogue. Pure: no I/O.

export const FESTIVAL_WINDOW_DAYS = 45;

/** Whole days from date a to date b (YYYY-MM-DD); never negative. */
function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 86_400_000)) : 0;
}
export const BASKET_MAX = 6;

export interface FestivalLike {
  name: string;
  name_ta: string | null;
  name_hi: string | null;
  festival_date: string;
}

/** A basket entry: the product SKU, and name keywords used when the SKU is not loaded. */
export interface BasketEntry {
  sku: string;
  keywords: readonly string[];
}

/** Baskets keyed by festival name (lower case). A festival without one shows only its header. */
export const FESTIVAL_BASKETS: Readonly<Record<string, readonly BasketEntry[]>> = {
  pongal: [
    { sku: 'jaggery-loose', keywords: ['jaggery'] },
    { sku: 'rice-ponni-loose', keywords: ['ponni', 'raw rice'] },
    { sku: 'moong-dal-loose', keywords: ['moong dal'] },
    { sku: 'sugar-loose', keywords: ['sugar'] },
    { sku: 'cashew-loose', keywords: ['cashew'] },
    { sku: 'aavin-ghee-200ml', keywords: ['ghee'] },
    { sku: 'amul-ghee-1l', keywords: ['ghee'] },
    { sku: 'fortune-sunflower-1l', keywords: ['sunflower oil'] },
  ],
};

/** Earliest festival from `today` up to `window` days ahead, or null. */
export function pickFestival<F extends FestivalLike>(
  rows: readonly F[],
  today: string,
  window = FESTIVAL_WINDOW_DAYS,
): { festival: F; days: number } | null {
  const next = rows
    .filter((f) => f.festival_date >= today)
    .sort((a, b) => a.festival_date.localeCompare(b.festival_date))[0];
  if (!next) return null;
  const days = daysBetween(today, next.festival_date);
  return days <= window ? { festival: next, days } : null;
}

/** The festival's name in the UI language, falling back to English. */
export function festivalName(f: FestivalLike, lang: string): string {
  if (lang === 'ta' && f.name_ta) return f.name_ta;
  if (lang === 'hi' && f.name_hi) return f.name_hi;
  return f.name;
}

interface CatalogueLike {
  shop_product_id: string;
  name: string;
  sku?: string | null;
}

/**
 * Basket items this shop sells, in basket order, at most `max`. Each entry matches by SKU; when
 * no catalogue item carries a SKU, by name keywords (each item used once).
 */
export function matchBasket<T extends CatalogueLike>(
  festivalName: string,
  catalogue: readonly T[],
  max = BASKET_MAX,
): T[] {
  const basket = FESTIVAL_BASKETS[festivalName.trim().toLowerCase()];
  if (!basket) return [];
  const haveSku = catalogue.some((c) => c.sku);
  const used = new Set<string>();
  const out: T[] = [];
  for (const entry of basket) {
    if (out.length >= max) break;
    const hit = haveSku
      ? catalogue.find((c) => c.sku === entry.sku)
      : catalogue.find(
          (c) =>
            !used.has(c.shop_product_id) &&
            entry.keywords.some((k) => c.name.toLowerCase().includes(k)),
        );
    if (hit && !used.has(hit.shop_product_id)) {
      used.add(hit.shop_product_id);
      out.push(hit);
    }
  }
  return out;
}
