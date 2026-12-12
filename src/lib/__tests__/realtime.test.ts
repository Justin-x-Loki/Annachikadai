import { beforeAll, describe, expect, it } from 'vitest';

let mod: typeof import('../realtime.ts');

beforeAll(async () => {
  // supabase.ts needs public env at import; the client is never used (no network).
  process.env.EXPO_PUBLIC_SUPABASE_URL ??= 'http://localhost:54321';
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??= 'test-key';
  mod = await import('../realtime.ts');
});

describe('customer stock counts', () => {
  it('keeps the exact count only for items running low', () => {
    const rows = [
      { id: 'plenty', stock: 40, reorder_level: 5 },
      { id: 'low', stock: 3, reorder_level: 5 },
      { id: 'edge', stock: 5, reorder_level: 5 },
      { id: 'loose', stock: 1.5, reorder_level: 2 },
      { id: 'out', stock: 0, reorder_level: 5 },
    ];
    expect(mod.lowCountsFromRows(rows)).toEqual({ low: 3, edge: 5, loose: 1.5 });
    expect(mod.bandsFromRows(rows)).toMatchObject({ plenty: 'in_stock', low: 'few_left', out: 'out_of_stock' });
  });

  it('an item with only expired stock is out of stock for customers (Amul Fresh Paneer, 37 packets of 10 Dec)', () => {
    const rows = [
      { id: 'paneer', stock: 37, reorder_level: 8, expires_on: '2026-12-10', expiry_qty: 37, next_expires_on: null },
      { id: 'part', stock: 37, reorder_level: 8, expires_on: '2026-12-10', expiry_qty: 34, next_expires_on: '2027-03-12' },
      { id: 'today', stock: 37, reorder_level: 8, expires_on: '2026-12-12', expiry_qty: 37, next_expires_on: null },
    ];
    expect(mod.bandsFromRows(rows, '2026-12-12')).toEqual({ paneer: 'out_of_stock', part: 'few_left', today: 'in_stock' });
    expect(mod.lowCountsFromRows(rows, '2026-12-12')).toEqual({ part: 3 });
  });
});
