// Distributor mode (migration 0023): pure helpers shared by the owner's Supply screen, Bill box
// purchases and the distributor's screens. No React, no network.
import type {
  SupplyItem,
  SupplyOrder,
  SupplyReason,
  SupplyStatus,
  Unit,
} from '@shared/contracts/types.ts';

import { istDayRangeIso, istTodayYmd, addDaysYmd } from './billDay.ts';

/** Raw supply_orders row (+ embedded items) as PostgREST / the RPCs return it. */
export interface SupplyOrderRow {
  id: string;
  order_no: number | string;
  order_ref: string;
  shop_id: string;
  distributor_id: string;
  kind: string;
  settle: string | null;
  status: string;
  eta: string | null;
  total_paise: number;
  pay_status: string;
  payment_mode: string | null;
  credit_used_paise: number;
  paid_at: string | null;
  note: string | null;
  reject_reason: string | null;
  created_at: string;
  accepted_at: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  closed_at: string | null;
  items?: SupplyItemRow[] | null;
  supply_order_items?: SupplyItemRow[] | null;
}

export interface SupplyItemRow {
  id: string;
  shop_product_id: string;
  product_id: string;
  name: string;
  qty: number | string;
  unit: string;
  unit_cost_paise: number;
  mrp_paise: number;
  amount_paise: number;
  reason: string | null;
}

export function toSupplyItem(r: SupplyItemRow): SupplyItem {
  return {
    id: r.id,
    shop_product_id: r.shop_product_id,
    product_id: r.product_id,
    name: r.name,
    qty: Number(r.qty),
    unit: r.unit as Unit,
    unit_cost_paise: r.unit_cost_paise,
    mrp_paise: r.mrp_paise,
    amount_paise: r.amount_paise,
    reason: (r.reason as SupplyReason | null) ?? null,
  };
}

/** Row to SupplyOrder. `items` keeps the previous lines when the row has none (a Realtime row). */
export function toSupplyOrder(r: SupplyOrderRow, keepItems?: SupplyItem[]): SupplyOrder {
  const raw = r.items ?? r.supply_order_items ?? null;
  return {
    id: r.id,
    order_no: Number(r.order_no),
    order_ref: r.order_ref ?? orderRef(Number(r.order_no)),
    shop_id: r.shop_id,
    distributor_id: r.distributor_id,
    kind: r.kind as SupplyOrder['kind'],
    settle: (r.settle as SupplyOrder['settle']) ?? null,
    status: r.status as SupplyStatus,
    eta: r.eta,
    total_paise: r.total_paise,
    pay_status: r.pay_status as SupplyOrder['pay_status'],
    payment_mode: (r.payment_mode as SupplyOrder['payment_mode']) ?? null,
    credit_used_paise: r.credit_used_paise ?? 0,
    paid_at: r.paid_at,
    note: r.note,
    reject_reason: r.reject_reason,
    created_at: r.created_at,
    accepted_at: r.accepted_at,
    dispatched_at: r.dispatched_at,
    delivered_at: r.delivered_at,
    closed_at: r.closed_at,
    items: raw ? raw.map(toSupplyItem).sort((a, b) => a.name.localeCompare(b.name)) : (keepItems ?? []),
  };
}

/** "SO-00042". */
export function orderRef(no: number): string {
  return `SO-${String(no).padStart(5, '0')}`;
}

export const ACTIVE_STATUSES: readonly SupplyStatus[] = ['placed', 'accepted', 'dispatched'];
export const isActive = (o: Pick<SupplyOrder, 'status'>): boolean => ACTIVE_STATUSES.includes(o.status);

/** Newest first. */
export function sortSupplyOrders(orders: readonly SupplyOrder[]): SupplyOrder[] {
  return [...orders].sort((a, b) => b.order_no - a.order_no);
}

/** Insert or replace one order (by id), keeping its lines when the new row carries none. */
export function mergeSupplyOrder(orders: readonly SupplyOrder[], next: SupplyOrder): SupplyOrder[] {
  const old = orders.find((o) => o.id === next.id);
  const merged = old && next.items.length === 0 ? { ...next, items: old.items } : next;
  return sortSupplyOrders([...orders.filter((o) => o.id !== next.id), merged]);
}

/** What the distributor can do next with an order. */
export type DistributorAction = 'accept' | 'reject' | 'dispatch' | 'deliver' | 'eta';
export function distributorActions(o: Pick<SupplyOrder, 'status' | 'pay_status'>): DistributorAction[] {
  switch (o.status) {
    case 'placed':
      return ['accept', 'reject'];
    case 'accepted':
      return o.pay_status === 'paid' ? ['dispatch', 'eta'] : ['dispatch', 'eta', 'reject'];
    case 'dispatched':
      return ['deliver', 'eta'];
    default:
      return [];
  }
}

/** The owner can pay once the distributor has accepted (the price is then fixed). */
export function canPay(o: Pick<SupplyOrder, 'kind' | 'status' | 'pay_status'>): boolean {
  return o.kind === 'restock' && o.pay_status === 'unpaid' && ['accepted', 'dispatched', 'delivered'].includes(o.status);
}
export const canCancel = (o: Pick<SupplyOrder, 'status'>): boolean => o.status === 'placed';

/** The amount still to pay after using `creditPaise` of return credit. */
export function amountDue(totalPaise: number, creditPaise: number): { credit: number; due: number } {
  const credit = Math.max(0, Math.min(creditPaise, totalPaise));
  return { credit, due: totalPaise - credit };
}

// ---------------------------------------------------------------------------
// ETA
// ---------------------------------------------------------------------------

const IST_MS = 330 * 60_000;

/** An IST wall-clock time (YYYY-MM-DD, hour, minute) as an ISO instant. */
export function istIso(ymd: string, hour: number, minute = 0): string {
  const { from } = istDayRangeIso(ymd);
  return new Date(Date.parse(from) + (hour * 60 + minute) * 60_000).toISOString();
}

export interface EtaChoice {
  key: 'today6' | 'tomorrow10' | 'tomorrow6' | 'in2';
  iso: string;
}

/** Quick ETA chips from `now`; "today 6 pm" only while it is still before 5 pm IST. */
export function etaChoices(now: Date = new Date()): EtaChoice[] {
  const today = istTodayYmd(now);
  const tomorrow = addDaysYmd(today, 1);
  const istHour = new Date(now.getTime() + IST_MS).getUTCHours();
  const out: EtaChoice[] = [];
  if (istHour < 17) out.push({ key: 'today6', iso: istIso(today, 18) });
  out.push({ key: 'tomorrow10', iso: istIso(tomorrow, 10) });
  out.push({ key: 'tomorrow6', iso: istIso(tomorrow, 18) });
  out.push({ key: 'in2', iso: istIso(addDaysYmd(today, 2), 10) });
  return out;
}

/** Which day an ETA falls on, relative to today (IST): 0 today, 1 tomorrow, -1 yesterday … */
export function etaDayOffset(iso: string, now: Date = new Date()): number {
  const day = istTodayYmd(new Date(iso));
  const today = istTodayYmd(now);
  const a = Date.parse(`${day}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}

/** "6:00 pm" in IST, whatever the device time zone. */
export function istTime(iso: string): string {
  const d = new Date(Date.parse(iso) + IST_MS);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** An ETA in the past while the order is not delivered yet. */
export function isLate(o: Pick<SupplyOrder, 'eta' | 'status'>, now: Date = new Date()): boolean {
  return !!o.eta && (o.status === 'accepted' || o.status === 'dispatched') && Date.parse(o.eta) < now.getTime();
}

// ---------------------------------------------------------------------------
// Bill box: purchases of one day
// ---------------------------------------------------------------------------

export interface PurchaseSummary {
  /** Money paid out that day (after credit). */
  paidPaise: number;
  count: number;
  byMode: { cash: number; upi: number };
  /** Return credit used on those payments. */
  creditUsedPaise: number;
  /** Credit returns delivered that day. */
  creditReceivedPaise: number;
}

/**
 * `paid`: restock orders paid on the day. `credits`: credit returns delivered on the day.
 */
export function purchaseSummary(paid: readonly SupplyOrder[], credits: readonly SupplyOrder[]): PurchaseSummary {
  const s: PurchaseSummary = { paidPaise: 0, count: 0, byMode: { cash: 0, upi: 0 }, creditUsedPaise: 0, creditReceivedPaise: 0 };
  for (const o of paid) {
    const cash = o.total_paise - o.credit_used_paise;
    s.paidPaise += cash;
    s.count += 1;
    s.creditUsedPaise += o.credit_used_paise;
    if (o.payment_mode === 'cash') s.byMode.cash += cash;
    else if (o.payment_mode === 'upi') s.byMode.upi += cash;
  }
  for (const o of credits) s.creditReceivedPaise += o.total_paise;
  return s;
}

/** Margin of one line: (shop rate − buying price) / shop rate, as a whole percent; null if unknown. */
export function marginPct(shopPricePaise: number, costPaise: number): number | null {
  if (!(shopPricePaise > 0)) return null;
  return Math.round(((shopPricePaise - costPaise) / shopPricePaise) * 100);
}
