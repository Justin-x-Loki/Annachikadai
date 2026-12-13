// Owner stock: pure list logic for the Stock tab and the counter's "N left" tag, plus the two
// actions (receive / remove) that go through the adjust_stock RPC. No React here, so the voice
// track can call the same functions for "Surf evlo irukku?" and "maal aaya, pathu Surf".
import type { CatalogueItem, Uuid } from '@shared/contracts/types.ts';

import { expiredStock, freshStock, type DatedStock } from '@shared/stock.ts';

import { adjustStock } from '@/lib/db.ts';
import { t } from '@/lib/i18n.ts';
import { lineUnit, unitLabel } from '@/lib/lineQty.ts';
import type { StockAdjustment } from '@/lib/rpcTypes.ts';

import { istToday } from './expiry.ts';

/** What the stock list needs for one item. A CatalogueItem satisfies it. */
export type StockItem = Pick<
  CatalogueItem,
  'shop_product_id' | 'name' | 'brand' | 'category' | 'is_loose' | 'unit' | 'pack_size' | 'stock' | 'reorder_level'
>;

export type StockLevel = 'out' | 'low' | 'ok';

export function stockLevel(stock: number, reorderLevel: number): StockLevel {
  if (stock <= 0) return 'out';
  return stock <= reorderLevel ? 'low' : 'ok';
}

/** Low stock = at or below the reorder level (includes out of stock). */
export function isLowStock(item: Pick<StockItem, 'stock' | 'reorder_level'>): boolean {
  return stockLevel(item.stock, item.reorder_level) !== 'ok';
}

/** "12", "4.5": at most three decimals, no trailing zeros. Negative (oversold) stock shows as 0. */
export function formatStock(stock: number): string {
  return String(Math.round(Math.max(0, stock) * 1000) / 1000);
}

/** Unit the stock is counted in: kg / l for loose goods, pkt / pc for packs. */
export function stockUnit(item: Pick<StockItem, 'is_loose' | 'unit' | 'name'>): string {
  return unitLabel(lineUnit(item as CatalogueItem), item.name);
}

/** "4 kg", "12 pkt". */
export function stockText(item: StockItem): string {
  return `${formatStock(item.stock)} ${stockUnit(item)}`;
}

/**
 * Tag for a counter bill line: "0 left" / "4 left" (in the UI language) when stock is at or below
 * the reorder level, otherwise null (no tag).
 */
export function stockTag(level: Pick<StockItem, 'stock' | 'reorder_level'> | null | undefined): string | null {
  if (!level || !isLowStock(level)) return null;
  return t('stock.left', { n: formatStock(level.stock) });
}

/**
 * Is part of this bill line past its date? Only when the line needs more than the stock that is
 * still good (stock - expired quantity, 0021); an item that merely ran out is not "expired".
 */
export function billsExpired(level: DatedStock | null | undefined, qty: number, today: string = istToday()): boolean {
  return !!level && expiredStock(level, today) > 0 && qty > freshStock(level, today);
}

/** The tag of a counter bill line: "0 left", "expired", or both. */
export function lineTag(level: (Pick<StockItem, 'stock' | 'reorder_level'> & DatedStock) | null | undefined, qty: number, today: string = istToday()): string | null {
  return [stockTag(level), billsExpired(level, qty, today) ? t('stock.expiredTag') : null].filter(Boolean).join(' · ') || null;
}

/** Low stock first (emptiest first), then everything else; A to Z inside each group. */
export function sortStock<T extends StockItem>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const la = isLowStock(a);
    const lb = isLowStock(b);
    if (la !== lb) return la ? -1 : 1;
    if (la && a.stock !== b.stock) return a.stock - b.stock;
    return a.name.localeCompare(b.name);
  });
}

/** Case-insensitive search over name, brand and category; every typed word must match. */
export function searchStock<T extends StockItem>(items: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  return items.filter((it) => {
    const hay = `${it.name} ${it.brand ?? ''} ${it.category}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export interface StockSummary {
  total: number;
  low: number;
  out: number;
}

export function summariseStock(items: readonly StockItem[]): StockSummary {
  let low = 0;
  let out = 0;
  for (const it of items) {
    const l = stockLevel(it.stock, it.reorder_level);
    if (l === 'out') out++;
    else if (l === 'low') low++;
  }
  return { total: items.length, low, out };
}

/** Applies live levels (realtime / RPC result) on top of a loaded catalogue. */
export function withLevels<T extends StockItem>(
  items: readonly T[],
  levels: Readonly<
    Record<
      Uuid,
      | { stock: number; reorder_level: number; expires_on?: string | null; expiry_qty?: number | null; next_expires_on?: string | null }
      | undefined
    >
  >,
): T[] {
  return items.map((it) => {
    const l = levels[it.shop_product_id];
    if (!l) return it;
    const next = { ...it, stock: l.stock, reorder_level: l.reorder_level };
    // Live expiry (0016) only for items that carry the field.
    if (l.expires_on === undefined || !('expires_on' in it)) return next;
    return { ...next, expires_on: l.expires_on, expiry_qty: l.expiry_qty ?? null, next_expires_on: l.next_expires_on ?? null };
  });
}

function positive(qty: number): number {
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('Quantity must be more than zero');
  return Math.round(qty * 1000) / 1000;
}

/**
 * Receive stock (ledger type 'receipt'). `qty` in packs, or kg / l for loose goods.
 * `expiresOn` (YYYY-MM-DD, needs migration 0016): the new stock's expiry. With 0021 this delivery
 * keeps its own date next to what was there.
 */
export function receiveStock(
  shopProductId: Uuid,
  qty: number,
  reason: string | null = 'Stock received',
  expiresOn?: string | null,
): Promise<StockAdjustment> {
  return adjustStock({
    p_shop_product_id: shopProductId,
    p_delta: positive(qty),
    p_reason: reason,
    ...(expiresOn ? { p_expires_on: expiresOn } : {}),
  });
}

/** Take stock off the shelf count (ledger type 'adjustment'): damage, expiry, a recount. */
export function removeStock(shopProductId: Uuid, qty: number, reason: string | null = 'Stock correction'): Promise<StockAdjustment> {
  return adjustStock({ p_shop_product_id: shopProductId, p_delta: -positive(qty), p_reason: reason });
}
