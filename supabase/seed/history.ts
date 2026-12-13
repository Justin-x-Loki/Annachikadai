// Simulated sales history for the demo shops (round 3, F7). Pure and deterministic: the quantity a
// shop sold of a product on a calendar day depends only on (shop id, sku, date), so re-running the
// seed on any day reproduces the same past. This is DEMO DATA: the app says so wherever it is used.
//
// Shape of the data:
//   - a steady base rate per shop and product, busier on weekends, with day-to-day noise;
//   - a clear Pongal spike on 10-16 January for the Pongal basket (jaggery, ghee, moong dal,
//     raw rice, cashew, sugar, cooking oil). Pongal is 14 January; people shop in the days before.
import { PRODUCTS } from './products.ts';
import { DEMO_SHOP_IDS } from './shops.ts';
import { buildShopProducts } from './stock.ts';
import type { SeedProduct, SeedShopProduct } from './types.ts';
import { hash32 } from './util.ts';

/** How far back the seed goes: yesterday and the 399 days before it. */
export const HISTORY_DAYS = 400;

/** Pongal basket: sku -> how many times the normal rate sells in the Pongal window. */
export const FESTIVAL_UPLIFT: Readonly<Record<string, number>> = {
  'jaggery-loose': 3.0,
  'cashew-loose': 2.8,
  'moong-dal-loose': 2.6,
  'rice-ponni-loose': 2.5,
  'aavin-ghee-200ml': 2.5,
  'aavin-ghee-500ml': 2.7,
  'amul-ghee-1l': 2.7,
  'sugar-loose': 2.4,
  'fortune-sunflower-1l': 2.3,
  'gold-winner-1l': 2.3,
  'sundrop-heart-1l': 2.3,
  'fortune-rice-bran-1l': 2.3,
};

export interface SeedSale {
  shop_id: string;
  sku: string;
  /** Calendar day in the shop's time zone (IST), YYYY-MM-DD. */
  day: string;
  qty: number;
}

export interface SeedBill {
  shop_id: string;
  client_bill_id: string;
  bill_no: number;
  created_at: string;
  payment_mode: 'upi' | 'cash' | 'credit';
  total_paise: number;
  lines: { sku: string; name: string; qty: number; unit: string; rate_paise: number; amount_paise: number }[];
}

const DAY_MS = 86_400_000;

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** The `days` days before `today`, oldest first: today-days .. today-1. */
export function historyDays(today: string, days: number = HISTORY_DAYS): string[] {
  return Array.from({ length: days }, (_, i) => addDays(today, i - days));
}

/** 10-16 January of any year. */
export function inPongalWindow(day: string): boolean {
  const d = Number(day.slice(8, 10));
  return day.slice(5, 7) === '01' && d >= 10 && d <= 16;
}

/** 0..1, deterministic. */
function unit01(key: string): number {
  return (hash32(key) % 10_000) / 10_000;
}

/** Average units a shop sells of a product on a normal weekday (packs, or kg / l for loose goods). */
function baseRate(shopId: string, p: SeedProduct): number {
  const u = unit01(`base|${shopId}|${p.sku}`);
  if (p.sku === 'jaggery-loose') return 2.5 + u; // 2.5-3.5 kg a day
  if (p.sku === 'cashew-loose') return 0.8 + 0.6 * u;
  // A 1 L tin of ghee moves slower than a 200 ml jar or a litre of oil.
  if (p.sku in FESTIVAL_UPLIFT) return p.is_loose ? 4 + 3 * u : p.mrp_paise > 30_000 ? 1 + u : 3 + 2 * u;
  if (p.is_loose) return p.mrp_paise > 30_000 ? 0.4 + 0.6 * u : 1.5 + 4 * u; // spices sell in small amounts
  // Cheap fast movers (biscuits, noodles, milk) sell more than a big atta bag or a hair oil.
  if (p.mrp_paise <= 3_000) return 3 + 6 * u;
  if (p.mrp_paise <= 15_000) return 1 + 3 * u;
  return 0.3 + 1.2 * u;
}

const WEEKDAY = [1.3, 0.95, 0.9, 0.95, 1.0, 1.05, 1.2]; // Sunday first

/** Units sold by one shop of one product on one day. Loose goods in steps of 0.25, packs whole. */
export function dailyQty(shopId: string, p: SeedProduct, day: string): number {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  const noise = 0.8 + 0.4 * unit01(`noise|${shopId}|${p.sku}|${day}`);
  const festival = inPongalWindow(day) ? (FESTIVAL_UPLIFT[p.sku] ?? 1) : 1;
  const x = baseRate(shopId, p) * WEEKDAY[weekday]! * noise * festival;
  if (p.is_loose) return Math.round(x * 4) / 4;
  // Unbiased whole packs: 2.3 becomes 3 on 30% of days, 2 otherwise.
  return Math.floor(x + unit01(`round|${shopId}|${p.sku}|${day}`));
}

const BY_SKU = new Map(PRODUCTS.map((p) => [p.sku, p]));

/** One row per shop, stocked product and day with a sale (zero days are left out). */
export function buildSalesHistory(
  today: string,
  days: number = HISTORY_DAYS,
  shopProducts: readonly SeedShopProduct[] = buildShopProducts(),
): SeedSale[] {
  const out: SeedSale[] = [];
  const range = historyDays(today, days);
  for (const sp of shopProducts) {
    const p = BY_SKU.get(sp.sku);
    if (!p) continue;
    for (const day of range) {
      const qty = dailyQty(sp.shop_id, p, day);
      if (qty > 0) out.push({ shop_id: sp.shop_id, sku: sp.sku, day, qty });
    }
  }
  return out;
}

function hex(key: string): string {
  return hash32(key).toString(16).padStart(8, '0');
}

/** Stable, valid UUID (version 4 layout) for a simulated bill, so re-seeding is idempotent. */
function billUuid(shopId: string, day: string, i: number): string {
  const h = hex(`a|${shopId}|${day}|${i}`) + hex(`b|${shopId}|${day}|${i}`) + hex(`c|${shopId}|${day}|${i}`) + hex(`d|${shopId}|${day}|${i}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * One day's history as closed, paid bills, so "yesterday's sales and bill count" in the briefing
 * has numbers on a freshly reset demo. Every unit in the day's history lands on exactly one bill.
 */
export function buildYesterdayBills(
  shopId: string,
  day: string,
  shopProducts: readonly SeedShopProduct[] = buildShopProducts(),
): SeedBill[] {
  const count = 28 + (hash32(`bills|${shopId}|${day}`) % 18); // 28-45 customers
  const bills: SeedBill[] = Array.from({ length: count }, (_, i) => {
    // Spread over 07:00-21:00 IST (01:30-15:30 UTC).
    const at = Date.parse(`${day}T01:30:00Z`) + Math.floor((i * 14 * 3_600_000) / count);
    const mode = hash32(`mode|${shopId}|${day}|${i}`) % 10;
    return {
      shop_id: shopId,
      client_bill_id: billUuid(shopId, day, i),
      bill_no: (i % 5) + 1,
      created_at: new Date(at).toISOString(),
      payment_mode: mode < 6 ? 'upi' : mode < 9 ? 'cash' : 'credit',
      total_paise: 0,
      lines: [],
    };
  });
  for (const sp of shopProducts) {
    if (sp.shop_id !== shopId) continue;
    const p = BY_SKU.get(sp.sku);
    if (!p) continue;
    const qty = dailyQty(shopId, p, day);
    if (qty <= 0) continue;
    // Split a day's quantity over up to three customers.
    const parts = Math.min(3, p.is_loose ? Math.max(1, Math.floor(qty)) : qty);
    const each = p.is_loose ? Math.floor((qty / parts) * 4) / 4 : Math.floor(qty / parts);
    for (let k = 0; k < parts; k++) {
      const q = k === parts - 1 ? Math.round((qty - each * (parts - 1)) * 1000) / 1000 : each;
      if (q <= 0) continue;
      const bill = bills[hash32(`slot|${shopId}|${sp.sku}|${day}|${k}`) % count]!;
      const same = bill.lines.find((l) => l.sku === sp.sku);
      if (same) {
        same.qty = Math.round((same.qty + q) * 1000) / 1000;
        same.amount_paise = Math.round(same.qty * same.rate_paise);
      } else {
        bill.lines.push({
          sku: sp.sku,
          name: p.name,
          qty: q,
          unit: p.is_loose ? p.unit : 'pcs',
          rate_paise: sp.price_paise,
          amount_paise: Math.round(q * sp.price_paise),
        });
      }
    }
  }
  const filled = bills.filter((b) => b.lines.length > 0);
  for (const b of filled) b.total_paise = b.lines.reduce((s, l) => s + l.amount_paise, 0);
  return filled;
}

export { DEMO_SHOP_IDS };
