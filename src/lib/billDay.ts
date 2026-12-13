// Pure helpers for the owner's Bills tab: India calendar days (the shops' time zone) and day totals.

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** One line of a closed bill. */
export interface DayBillItem {
  shop_product_id: string;
  name: string;
  qty: number;
  unit: string;
  rate_paise: number;
  amount_paise: number;
}

/** A closed bill with all its lines. invoice_no is null on a database without migration 0020. */
export interface DayBill {
  id: string;
  invoice_no: number | null;
  bill_no: number;
  status: string;
  total_paise: number;
  payment_mode: string | null;
  created_at: string;
  paid_at: string | null;
  items: DayBillItem[];
}

export type PayBucket = 'cash' | 'upi' | 'credit' | 'unpaid';

export interface DaySummary {
  count: number;
  totalPaise: number;
  byMode: Record<PayBucket, { count: number; totalPaise: number }>;
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function ymdParts(ymd: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) throw new Error(`bad date: ${ymd}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Today's date in India as YYYY-MM-DD. */
export function istTodayYmd(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + IST_MS);
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}`;
}

/** YYYY-MM-DD shifted by n calendar days. */
export function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymdParts(ymd);
  const t = new Date(Date.UTC(y, m - 1, d) + n * DAY_MS);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** [from, to) of an India calendar day as ISO timestamps. */
export function istDayRangeIso(ymd: string): { from: string; to: string } {
  const [y, m, d] = ymdParts(ymd);
  const start = Date.UTC(y, m - 1, d) - IST_MS;
  return { from: new Date(start).toISOString(), to: new Date(start + DAY_MS).toISOString() };
}

/** A Date at noon UTC of that day: safe for weekday / month formatting in any time zone. */
export function ymdToDate(ymd: string): Date {
  const [y, m, d] = ymdParts(ymd);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

export function payBucket(mode: string | null): PayBucket {
  return mode === 'cash' || mode === 'upi' || mode === 'credit' ? mode : 'unpaid';
}

export function daySummary(bills: readonly DayBill[]): DaySummary {
  const byMode: DaySummary['byMode'] = {
    cash: { count: 0, totalPaise: 0 },
    upi: { count: 0, totalPaise: 0 },
    credit: { count: 0, totalPaise: 0 },
    unpaid: { count: 0, totalPaise: 0 },
  };
  let totalPaise = 0;
  for (const b of bills) {
    totalPaise += b.total_paise;
    const m = byMode[payBucket(b.payment_mode)];
    m.count += 1;
    m.totalPaise += b.total_paise;
  }
  return { count: bills.length, totalPaise, byMode };
}

/** Bill number for display: the running number, or a short id on a database without 0020. */
export function billRef(b: Pick<DayBill, 'id' | 'invoice_no'>): string {
  return b.invoice_no != null
    ? String(b.invoice_no)
    : b.id.replace(/-/g, '').slice(-6).toUpperCase();
}
