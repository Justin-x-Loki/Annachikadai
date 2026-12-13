import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addDaysYmd,
  billRef,
  daySummary,
  istDayRangeIso,
  istTodayYmd,
  type DayBill,
} from '../billDay.ts';

// ---- a tiny fake of the supabase query builder used by getBillsForDay ----
type Reply = { data: unknown[] | null; error: { message: string; code: string } | null };
const selects: string[] = [];
const filters: unknown[][] = [];
let replies: Reply[] = [];

function builder() {
  const b = {
    select(cols: string) {
      selects.push(cols);
      return b;
    },
    eq: (...a: unknown[]) => (filters.push(['eq', ...a]), b),
    gte: (...a: unknown[]) => (filters.push(['gte', ...a]), b),
    lt: (...a: unknown[]) => (filters.push(['lt', ...a]), b),
    order: () => b,
    range: () => Promise.resolve(replies.shift() ?? { data: [], error: null }),
  };
  return b;
}

vi.mock('../supabase.ts', () => ({ supabase: { from: () => builder() } }));

const db = await import('../db.ts');

beforeEach(() => {
  selects.length = 0;
  filters.length = 0;
  replies = [];
});

const bill = (over: Partial<DayBill>): DayBill => ({
  id: '0190aaaa-bbbb-7ccc-8ddd-eeeeff123456',
  invoice_no: 1,
  bill_no: 1,
  status: 'paid',
  total_paise: 0,
  payment_mode: 'cash',
  created_at: '2026-12-12T05:00:00Z',
  paid_at: null,
  items: [],
  ...over,
});

describe('India calendar days', () => {
  it('istTodayYmd rolls over at midnight IST, not UTC', () => {
    expect(istTodayYmd(new Date('2026-12-11T18:29:00Z'))).toBe('2026-12-11');
    expect(istTodayYmd(new Date('2026-12-11T18:30:00Z'))).toBe('2026-12-12');
  });

  it('addDaysYmd crosses month and year ends', () => {
    expect(addDaysYmd('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysYmd('2027-03-01', -1)).toBe('2027-02-28');
    expect(addDaysYmd('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('istDayRangeIso covers exactly one IST day', () => {
    expect(istDayRangeIso('2026-12-12')).toEqual({
      from: '2026-12-11T18:30:00.000Z',
      to: '2026-12-12T18:30:00.000Z',
    });
  });
});

describe('daySummary', () => {
  it('totals the day and splits by payment mode', () => {
    const s = daySummary([
      bill({ total_paise: 1000, payment_mode: 'cash' }),
      bill({ total_paise: 2500, payment_mode: 'upi' }),
      bill({ total_paise: 500, payment_mode: 'cash' }),
      bill({ total_paise: 700, payment_mode: null, status: 'closed' }),
    ]);
    expect(s.count).toBe(4);
    expect(s.totalPaise).toBe(4700);
    expect(s.byMode.cash).toEqual({ count: 2, totalPaise: 1500 });
    expect(s.byMode.upi).toEqual({ count: 1, totalPaise: 2500 });
    expect(s.byMode.credit).toEqual({ count: 0, totalPaise: 0 });
    expect(s.byMode.unpaid).toEqual({ count: 1, totalPaise: 700 });
  });

  it('billRef shows the running number, or a short id without 0020', () => {
    expect(billRef({ id: 'x', invoice_no: 42 })).toBe('42');
    expect(billRef({ id: '0190aaaa-bbbb-7ccc-8ddd-eeeeff123456', invoice_no: null })).toBe(
      '123456',
    );
  });
});

describe('getBillsForDay', () => {
  const row = {
    id: 'b1',
    invoice_no: 7,
    bill_no: 2,
    status: 'paid',
    total_paise: 6000,
    payment_mode: 'upi',
    created_at: '2026-12-12T06:00:00Z',
    paid_at: '2026-12-12T06:01:00Z',
    bill_items: [{ shop_product_id: 'sp-rice', name: 'Rice', qty: '1.500', unit: 'kg', rate_paise: 4000, amount_paise: 6000 }],
  };

  it('reads one IST day with items and the bill number', async () => {
    replies = [{ data: [row], error: null }];
    const bills = await db.getBillsForDay('shop-1', '2026-12-12');
    expect(selects[0]).toContain('invoice_no');
    expect(selects[0]).toContain('bill_items(');
    expect(filters).toEqual([
      ['eq', 'shop_id', 'shop-1'],
      ['gte', 'created_at', '2026-12-11T18:30:00.000Z'],
      ['lt', 'created_at', '2026-12-12T18:30:00.000Z'],
    ]);
    expect(bills).toEqual([
      {
        id: 'b1',
        invoice_no: 7,
        bill_no: 2,
        status: 'paid',
        total_paise: 6000,
        payment_mode: 'upi',
        created_at: '2026-12-12T06:00:00Z',
        paid_at: '2026-12-12T06:01:00Z',
        items: [{ shop_product_id: 'sp-rice', name: 'Rice', qty: 1.5, unit: 'kg', rate_paise: 4000, amount_paise: 6000 }],
      },
    ]);
  });

  it('falls back without invoice_no on a database without migration 0020', async () => {
    const { invoice_no: _n, ...old } = row;
    replies = [
      { data: null, error: { message: 'column bills.invoice_no does not exist', code: '42703' } },
      { data: [old], error: null },
    ];
    const bills = await db.getBillsForDay('shop-1', '2026-12-12');
    expect(selects).toHaveLength(2);
    expect(selects[1]).not.toContain('invoice_no');
    expect(bills[0]!.invoice_no).toBeNull();
  });

  it('passes other errors through', async () => {
    replies = [{ data: null, error: { message: 'permission denied', code: '42501' } }];
    await expect(db.getBillsForDay('shop-1', '2026-12-12')).rejects.toThrow('permission denied');
  });
});
