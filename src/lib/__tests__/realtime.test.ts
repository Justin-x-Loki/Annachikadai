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
});
