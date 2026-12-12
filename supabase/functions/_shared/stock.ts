import type { StockBand } from './contracts/types.ts';

/** Customer-facing availability band. Never expose the count itself (PRD CM-3). */
export function stockBand(stock: number, reorderLevel: number): StockBand {
  if (stock <= 0) return 'out_of_stock';
  if (stock <= reorderLevel) return 'few_left';
  return 'in_stock';
}

/** The stock fields of a shop_products row (expiry: 0016, quantities: 0021). */
export interface DatedStock {
  stock: number;
  /** Nearest expiry date ('YYYY-MM-DD'); null or missing = not tracked. */
  expires_on?: string | null;
  /** How much of the stock carries that date; null = all of it. */
  expiry_qty?: number | null;
  next_expires_on?: string | null;
}

/** How much of the stock is past its date. An item is still good on the day it expires. */
export function expiredStock(s: DatedStock, today: string): number {
  const stock = Math.max(0, Number(s.stock));
  if (!s.expires_on || s.expires_on >= today) return 0;
  return Math.min(stock, s.expiry_qty === null || s.expiry_qty === undefined ? stock : Math.max(0, Number(s.expiry_qty)));
}

/** Stock that can still be sold: everything minus what is past its date. */
export function freshStock(s: DatedStock, today: string): number {
  return Math.round((Math.max(0, Number(s.stock)) - expiredStock(s, today)) * 1000) / 1000;
}
