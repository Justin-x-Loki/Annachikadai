// "Buy again": items this customer ordered before (any shop), matched to this shop's catalogue by
// product id, with a simple per-category "how long does it last" estimate. Pure: no I/O.

/** Days a typical home takes to finish one purchase, by catalogue category. */
export const CATEGORY_CYCLE_DAYS: Readonly<Record<string, number>> = {
  dairy: 2,
  bakery: 3,
  snacks: 7,
  staples: 14,
  pulses: 14,
  oil: 14,
  'personal-care': 30,
  detergent: 30,
};
export const DEFAULT_CYCLE_DAYS = 14;
export const BUY_AGAIN_MAX = 6;

export function cycleDays(category: string | null | undefined): number {
  const key = (category ?? '').trim().toLowerCase();
  return CATEGORY_CYCLE_DAYS[key] ?? DEFAULT_CYCLE_DAYS;
}

/** One ordered product from the customer's own past orders. */
export interface PastPurchase {
  product_id: string;
  /** Order time, ISO timestamp. */
  ordered_at: string;
}

/** YYYY-MM-DD of an ISO timestamp in India time. */
export function indiaDate(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 5.5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

/** Whole days from date a to date b (both YYYY-MM-DD); never negative. */
export function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 86_400_000)) : 0;
}

export interface BuyAgainEntry<T> {
  item: T;
  days_ago: number;
  cycle: number;
  due: boolean;
  last_ordered_at: string;
}

interface CatalogueLike {
  product_id: string;
  category: string;
}

/**
 * Last purchase per product, matched to this shop's catalogue; due items first, then newest
 * first; at most `max`. Products this shop does not sell are left out.
 */
export function buildBuyAgain<T extends CatalogueLike>(
  purchases: readonly PastPurchase[],
  catalogue: readonly T[],
  today: string,
  max = BUY_AGAIN_MAX,
): BuyAgainEntry<T>[] {
  const last = new Map<string, string>();
  for (const p of purchases) {
    const prev = last.get(p.product_id);
    if (!prev || p.ordered_at > prev) last.set(p.product_id, p.ordered_at);
  }
  const byProduct = new Map<string, T>();
  for (const c of catalogue) if (!byProduct.has(c.product_id)) byProduct.set(c.product_id, c);
  const out: BuyAgainEntry<T>[] = [];
  for (const [pid, at] of last) {
    const item = byProduct.get(pid);
    if (!item) continue;
    const days = daysBetween(indiaDate(at), today);
    const cycle = cycleDays(item.category);
    out.push({ item, days_ago: days, cycle, due: days >= cycle, last_ordered_at: at });
  }
  out.sort((a, b) =>
    a.due !== b.due ? (a.due ? -1 : 1) : b.last_ordered_at.localeCompare(a.last_ordered_at),
  );
  return out.slice(0, max);
}

/** Translator shape (the app passes useT()); keeps this module free of React. */
export type Translate = (
  key:
    | 'cust.boughtToday'
    | 'cust.boughtYesterday'
    | 'cust.boughtDaysAgo'
    | 'cust.runningLow'
    | 'cust.lastsAbout',
  vars?: Readonly<Record<string, string | number>>,
) => string;

/** "Bought 5 days ago · you may be running low" / "Bought today · lasts about 2 days". */
export function buyAgainLine(
  e: { days_ago: number; cycle: number; due: boolean },
  t: Translate,
): string {
  const when =
    e.days_ago === 0
      ? t('cust.boughtToday')
      : e.days_ago === 1
        ? t('cust.boughtYesterday')
        : t('cust.boughtDaysAgo', { n: e.days_ago });
  const need = e.due ? t('cust.runningLow') : t('cust.lastsAbout', { n: e.cycle });
  return `${when} · ${need}`;
}
