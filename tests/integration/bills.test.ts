import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminClient,
  cleanup,
  createCustomer,
  createOwner,
  createTestShop,
  type TestShop,
  type TestUser,
} from './helpers';

const admin = adminClient();

let shopA: TestShop;
let shopB: TestShop;
let ownerA: TestUser;
let ownerB: TestUser;
let customer: TestUser;

const lines = (...l: [number, number][]) =>
  l.map(([i, qty]) => ({ shop_product_id: shopA.products[i]!.shopProductId, qty }));

const closeArgs = (over: Record<string, unknown> = {}) => ({
  p_client_bill_id: crypto.randomUUID(),
  p_bill_no: 1,
  p_lines: lines([0, 2], [1, 1.5]),
  p_order_id: null,
  ...over,
});

async function stockOf(shopProductId: string): Promise<number> {
  const { data, error } = await admin.from('shop_products').select('stock').eq('id', shopProductId).single();
  if (error) throw new Error(error.message);
  return Number(data.stock);
}

beforeAll(async () => {
  shopA = await createTestShop();
  shopB = await createTestShop();
  ownerA = await createOwner(shopA.shopId);
  ownerB = await createOwner(shopB.shopId);
  customer = await createCustomer();
});
afterAll(cleanup);

describe('close_bill', () => {
  it('closes a bill: bill, items, movements, stock, DB re-pricing', async () => {
    const before = [await stockOf(shopA.products[0]!.shopProductId), await stockOf(shopA.products[1]!.shopProductId)];
    const args = closeArgs({
      // Junk client prices / names must be ignored.
      p_lines: [
        { ...lines([0, 2])[0], rate_paise: 1, amount_paise: 1, name: 'hacked' },
        { ...lines([1, 1.5])[0], rate_paise: 1, amount_paise: 1 },
      ],
    });
    const { data, error } = await ownerA.client.rpc('close_bill', args);
    expect(error).toBeNull();
    // 2 * 5000 + 1.5 * 12000 = 28000
    expect(data.total_paise).toBe(28000);
    expect(data.created).toBe(true);
    expect(data.shop_id).toBe(shopA.shopId);
    expect(data.bill_no).toBe(1);
    expect(data.lines).toHaveLength(2);
    // Test products are pack goods: since migration 0009 their lines are counted in packs ('pcs').
    expect(data.lines[0]).toMatchObject({ qty: 2, unit: 'pcs', rate_paise: 5000, amount_paise: 10000 });
    expect(data.lines[0].name).toMatch(/^Test Product/);

    const { data: bill } = await admin.from('bills').select('*').eq('id', data.bill_id).single();
    expect(bill).toMatchObject({
      status: 'closed',
      total_paise: 28000,
      client_bill_id: args.p_client_bill_id,
      created_by: ownerA.userId,
    });
    const { data: items } = await admin.from('bill_items').select('*').eq('bill_id', data.bill_id);
    expect(items).toHaveLength(2);
    const { data: moves } = await admin.from('stock_movements').select('*').eq('bill_id', data.bill_id);
    expect(moves).toHaveLength(2);
    expect(moves!.every((m) => m.type === 'sale' && m.shop_id === shopA.shopId)).toBe(true);
    expect(moves!.map((m) => Number(m.delta)).sort()).toEqual([-2, -1.5].sort());
    expect(await stockOf(shopA.products[0]!.shopProductId)).toBe(before[0]! - 2);
    expect(await stockOf(shopA.products[1]!.shopProductId)).toBe(before[1]! - 1.5);
  });

  it('is idempotent: a retry returns the same bill and does not decrement again', async () => {
    const args = closeArgs({ p_lines: lines([0, 3]) });
    const before = await stockOf(shopA.products[0]!.shopProductId);
    const first = await ownerA.client.rpc('close_bill', args);
    const second = await ownerA.client.rpc('close_bill', args);
    expect(first.error).toBeNull();
    expect(second.error).toBeNull();
    expect(second.data.bill_id).toBe(first.data.bill_id);
    expect(second.data.created).toBe(false);
    expect(second.data.total_paise).toBe(first.data.total_paise);
    expect(second.data.lines).toHaveLength(1);
    expect(await stockOf(shopA.products[0]!.shopProductId)).toBe(before - 3);
  });

  it('double submit (concurrent, same client_bill_id) decrements stock exactly once', async () => {
    const args = closeArgs({ p_lines: lines([1, 4]) });
    const before = await stockOf(shopA.products[1]!.shopProductId);
    const [a, b] = await Promise.all([
      ownerA.client.rpc('close_bill', args),
      ownerA.client.rpc('close_bill', args),
    ]);
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    expect(a.data.bill_id).toBe(b.data.bill_id);
    expect([a.data.created, b.data.created].sort()).toEqual([false, true]);
    expect(await stockOf(shopA.products[1]!.shopProductId)).toBe(before - 4);
    const { count } = await admin
      .from('bills')
      .select('id', { count: 'exact', head: true })
      .eq('client_bill_id', args.p_client_bill_id);
    expect(count).toBe(1);
  });

  it('allows stock to go negative (sale never stops)', async () => {
    const sp = shopA.products[0]!.shopProductId;
    await admin.from('shop_products').update({ stock: 1 }).eq('id', sp);
    const { error } = await ownerA.client.rpc('close_bill', closeArgs({ p_lines: lines([0, 3]) }));
    expect(error).toBeNull();
    expect(await stockOf(sp)).toBe(-2);
  });

  it('validates input', async () => {
    const bad = [
      closeArgs({ p_bill_no: 0 }),
      closeArgs({ p_bill_no: 6 }),
      closeArgs({ p_lines: [] }),
      closeArgs({ p_lines: lines([0, 0]) }),
      closeArgs({ p_lines: lines([0, -1]) }),
      closeArgs({ p_lines: [{ shop_product_id: crypto.randomUUID(), qty: 1 }] }),
    ];
    for (const args of bad) {
      const { error } = await ownerA.client.rpc('close_bill', args);
      expect(error, JSON.stringify(args.p_lines)).not.toBeNull();
      const { count } = await admin
        .from('bills')
        .select('id', { count: 'exact', head: true })
        .eq('client_bill_id', args.p_client_bill_id);
      expect(count).toBe(0);
    }
  });

  it("another shop's owner cannot close against this shop's products", async () => {
    const args = closeArgs();
    const before = await stockOf(shopA.products[0]!.shopProductId);
    const { error } = await ownerB.client.rpc('close_bill', args);
    expect(error).not.toBeNull();
    expect(await stockOf(shopA.products[0]!.shopProductId)).toBe(before);
  });

  it("cannot reuse another shop's client_bill_id to read its bill", async () => {
    const args = closeArgs();
    const ok = await ownerA.client.rpc('close_bill', args);
    expect(ok.error).toBeNull();
    const { data, error } = await ownerB.client.rpc('close_bill', {
      ...args,
      p_lines: [{ shop_product_id: shopB.products[0]!.shopProductId, qty: 1 }],
    });
    expect(error).not.toBeNull();
    expect(data).toBeNull();
  });

  it('a customer and an anonymous caller cannot call close_bill', async () => {
    const c = await customer.client.rpc('close_bill', closeArgs());
    expect(c.error).not.toBeNull();
    const { createClient } = await import('@supabase/supabase-js');
    const anon = createClient(process.env.EXPO_PUBLIC_SUPABASE_URL!, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const a = await anon.rpc('close_bill', closeArgs());
    expect(a.error).not.toBeNull();
  });

  it('closing with p_order_id completes the order; foreign / finished orders are refused', async () => {
    const mkOrder = async (shopId: string, status = 'placed', code = '1234') => {
      const { data, error } = await admin
        .from('customer_orders')
        .insert({ shop_id: shopId, customer_id: customer.userId, order_code: code, status, total_paise: 100 })
        .select('id')
        .single();
      if (error) throw new Error(error.message);
      return data.id as string;
    };
    const orderId = await mkOrder(shopA.shopId, 'ready', '1111');
    const { data, error } = await ownerA.client.rpc('close_bill', closeArgs({ p_order_id: orderId }));
    expect(error).toBeNull();
    const { data: order } = await admin.from('customer_orders').select('status, completed_at').eq('id', orderId).single();
    expect(order!.status).toBe('completed');
    expect(order!.completed_at).not.toBeNull();
    const { data: bill } = await admin.from('bills').select('order_id').eq('id', data.bill_id).single();
    expect(bill!.order_id).toBe(orderId);

    // Already completed.
    const again = await ownerA.client.rpc('close_bill', closeArgs({ p_order_id: orderId }));
    expect(again.error).not.toBeNull();

    // Other shop's order.
    const foreign = await mkOrder(shopB.shopId, 'placed', '2222');
    const f = await ownerA.client.rpc('close_bill', closeArgs({ p_order_id: foreign }));
    expect(f.error).not.toBeNull();
    const { data: fo } = await admin.from('customer_orders').select('status').eq('id', foreign).single();
    expect(fo!.status).toBe('placed');
  });
});

describe('mark_bill_paid', () => {
  let billId: string;
  beforeAll(async () => {
    const { data, error } = await ownerA.client.rpc('close_bill', closeArgs());
    if (error) throw new Error(error.message);
    billId = data.bill_id;
  });

  it('rejects other shops, customers and bad modes', async () => {
    expect((await ownerB.client.rpc('mark_bill_paid', { p_bill_id: billId, p_mode: 'cash' })).error).not.toBeNull();
    expect((await customer.client.rpc('mark_bill_paid', { p_bill_id: billId, p_mode: 'cash' })).error).not.toBeNull();
    expect((await ownerA.client.rpc('mark_bill_paid', { p_bill_id: billId, p_mode: 'bitcoin' })).error).not.toBeNull();
    const { data } = await admin.from('bills').select('status').eq('id', billId).single();
    expect(data!.status).toBe('closed');
  });

  it('marks paid, idempotent for the same mode, refuses a different mode', async () => {
    const r = await ownerA.client.rpc('mark_bill_paid', { p_bill_id: billId, p_mode: 'upi' });
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ bill_id: billId, status: 'paid', payment_mode: 'upi' });
    expect(r.data.paid_at).toBeTruthy();
    const again = await ownerA.client.rpc('mark_bill_paid', { p_bill_id: billId, p_mode: 'upi' });
    expect(again.error).toBeNull();
    expect(again.data.paid_at).toBe(r.data.paid_at);
    const other = await ownerA.client.rpc('mark_bill_paid', { p_bill_id: billId, p_mode: 'cash' });
    expect(other.error).not.toBeNull();
    const { data } = await admin.from('bills').select('status, payment_mode').eq('id', billId).single();
    expect(data).toMatchObject({ status: 'paid', payment_mode: 'upi' });
  });
});
