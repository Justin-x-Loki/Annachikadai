import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { fn: string; args: unknown }[] = [];
let reply: unknown = {};

vi.mock('../supabase.ts', () => ({
  supabase: {
    rpc(fn: string, args: unknown) {
      calls.push({ fn, args });
      return Promise.resolve({ data: reply, error: null });
    },
  },
}));

const db = await import('../db.ts');

beforeEach(() => {
  calls.length = 0;
  reply = {};
});

describe('round 4 RPC wrappers', () => {
  it('adjustStock uses the 3-argument form unless an expiry is given', async () => {
    await db.adjustStock({ p_shop_product_id: 'sp', p_delta: 2, p_reason: null });
    await db.adjustStock({ p_shop_product_id: 'sp', p_delta: 2, p_reason: null, p_expires_on: undefined });
    await db.adjustStock({ p_shop_product_id: 'sp', p_delta: 2, p_reason: 'x', p_expires_on: '2026-12-20' });
    expect(calls.map((c) => Object.keys(c.args as object).sort())).toEqual([
      ['p_delta', 'p_reason', 'p_shop_product_id'],
      ['p_delta', 'p_reason', 'p_shop_product_id'],
      ['p_delta', 'p_expires_on', 'p_reason', 'p_shop_product_id'],
    ]);
  });

  it('updateShopSettings sends nulls for unchanged fields and maps the row', async () => {
    reply = {
      id: 's', name: 'S', area: 'A', upi_vpa: 'me@okaxis', languages: ['ta', 'en'], is_test: false,
      created_at: 'x', ui_language: 'hi', onboarded_at: '2026-12-10T00:00:00Z',
    };
    const shop = await db.updateShopSettings({ ui_language: 'hi' });
    expect(calls[0]).toEqual({
      fn: 'update_shop_settings',
      args: { p_ui_language: 'hi', p_upi_vpa: null, p_name: null },
    });
    expect(shop).toEqual({
      id: 's', name: 'S', area: 'A', upi_vpa: 'me@okaxis', languages: ['ta', 'en'], is_test: false,
      ui_language: 'hi', onboarded_at: '2026-12-10T00:00:00Z', settings_available: true,
    });
  });

  it('toOwnerShop reads a database without 0015 as not chosen', () => {
    const s = db.toOwnerShop({ id: 's', name: 'S', area: 'A', upi_vpa: 'v@ok', languages: ['ta'], is_test: false });
    expect(s.ui_language).toBeNull();
    expect(s.onboarded_at).toBeNull();
    expect(s.settings_available).toBe(false);
  });

  it('createProduct drops the pack size of a loose good and fills nulls', async () => {
    await db.createProduct({ name: 'Ragi', unit: 'kg', is_loose: true, pack_size: 5, price_paise: 6000, qty: 2.5 });
    expect(calls[0]).toEqual({
      fn: 'create_product',
      args: {
        p_name: 'Ragi', p_brand: null, p_category: null, p_pack_size: null, p_unit: 'kg', p_is_loose: true,
        p_mrp_paise: null, p_price_paise: 6000, p_qty: 2.5, p_expiry: null,
      },
    });
  });

  it('createProduct sends p_gtin only when a barcode is known (0019); setProductGtin calls its RPC', async () => {
    await db.createProduct({ name: 'Tiger', unit: 'g', is_loose: false, pack_size: 100, price_paise: 1000, qty: 1, gtin: '8900000000012' });
    await db.createProduct({ name: 'Tiger', unit: 'g', is_loose: false, pack_size: 100, price_paise: 1000, qty: 1, gtin: null });
    await db.setProductGtin('sp-9', '8900000000029');
    expect((calls[0] as { args: Record<string, unknown> }).args.p_gtin).toBe('8900000000012');
    expect('p_gtin' in (calls[1] as { args: Record<string, unknown> }).args).toBe(false);
    expect(calls[2]).toEqual({ fn: 'set_product_gtin', args: { p_shop_product_id: 'sp-9', p_gtin: '8900000000029' } });
  });

  it('getExpiring and setExpiry call their RPCs', async () => {
    reply = [];
    await db.getExpiring();
    await db.getExpiring(3);
    await db.setExpiry({ p_shop_product_id: 'sp', p_expires_on: null });
    expect(calls).toEqual([
      { fn: 'get_expiring', args: { p_days: 7 } },
      { fn: 'get_expiring', args: { p_days: 3 } },
      { fn: 'set_expiry', args: { p_shop_product_id: 'sp', p_expires_on: null } },
    ]);
  });
});
