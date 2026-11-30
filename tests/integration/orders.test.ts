import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminClient,
  anonClient,
  cleanup,
  createCustomer,
  createOwner,
  createTestShop,
  type TestClient,
  type TestShop,
  type TestUser,
} from './helpers';

const admin = adminClient();

let shopA: TestShop;
let shopB: TestShop;
let ownerA: TestUser;
let custX: TestUser;
let custY: TestUser;

async function place(client: TestClient, shopId: string, items: { shop_product_id: string; qty: number }[]) {
  return client.rpc('place_order', { p_shop_id: shopId, p_items: items });
}

beforeAll(async () => {
  shopA = await createTestShop();
  shopB = await createTestShop();
  ownerA = await createOwner(shopA.shopId);
  custX = await createCustomer();
  custY = await createCustomer();
});

afterAll(cleanup);

describe('place_order', () => {
  it('places an order: 4-digit code, DB re-priced total, status placed, items stored, stock untouched', async () => {
    const [p1, p2] = shopA.products;
    const { data, error } = await place(custX.client, shopA.shopId, [
      { shop_product_id: p1.shopProductId, qty: 2 },
      { shop_product_id: p2.shopProductId, qty: 1 },
    ]);
    expect(error).toBeNull();
    const res = data as { order_id: string; order_code: string; total_paise: number; status: string };
    expect(res.order_code).toMatch(/^\d{4}$/);
    expect(res.status).toBe('placed');
    expect(res.total_paise).toBe(2 * 5000 + 12000);

    const { data: order } = await admin.from('customer_orders').select('*').eq('id', res.order_id).single();
    expect(order?.customer_id).toBe(custX.userId);
    expect(order?.status).toBe('placed');
    expect(order?.total_paise).toBe(22000);

    const { data: items } = await admin.from('customer_order_items').select('*').eq('order_id', res.order_id);
    expect(items).toHaveLength(2);
    const line1 = items?.find((i) => i.shop_product_id === p1.shopProductId);
    expect(Number(line1?.qty)).toBe(2);
    expect(line1?.rate_paise).toBe(5000);
    expect(line1?.amount_paise).toBe(10000);
    expect(line1?.name).toContain('Test Product');

    const { data: sp } = await admin.from('shop_products').select('stock').eq('id', p1.shopProductId).single();
    expect(Number(sp?.stock)).toBe(100);
  });

  it('merges duplicate lines', async () => {
    const p = shopA.products[0];
    const { data, error } = await place(custX.client, shopA.shopId, [
      { shop_product_id: p.shopProductId, qty: 1 },
      { shop_product_id: p.shopProductId, qty: 2 },
    ]);
    expect(error).toBeNull();
    expect((data as { total_paise: number }).total_paise).toBe(15000);
  });

  it('fails on insufficient stock, naming the item', async () => {
    const p = shopA.products[0];
    const { error } = await place(custX.client, shopA.shopId, [{ shop_product_id: p.shopProductId, qty: 101 }]);
    expect(error?.message).toMatch(/Not enough stock for Test Product/);
  });

  it("fails for another shop's product", async () => {
    const { error } = await place(custX.client, shopA.shopId, [
      { shop_product_id: shopB.products[0].shopProductId, qty: 1 },
    ]);
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/does not belong/);
  });

  it('rejects empty items and non-positive qty', async () => {
    expect((await place(custX.client, shopA.shopId, [])).error).not.toBeNull();
    const p = shopA.products[0];
    expect((await place(custX.client, shopA.shopId, [{ shop_product_id: p.shopProductId, qty: 0 }])).error).not.toBeNull();
    expect((await place(custX.client, shopA.shopId, [{ shop_product_id: p.shopProductId, qty: -1 }])).error).not.toBeNull();
  });

  it('an owner cannot place an order', async () => {
    const { error } = await place(ownerA.client, shopA.shopId, [
      { shop_product_id: shopA.products[0].shopProductId, qty: 1 },
    ]);
    expect(error).not.toBeNull();
  });

  it('anon (not signed in) cannot call place_order', async () => {
    const { error } = await place(anonClient(), shopA.shopId, [
      { shop_product_id: shopA.products[0].shopProductId, qty: 1 },
    ]);
    expect(error).not.toBeNull();
  });

  it("customer X cannot read customer Y's order", async () => {
    const { data } = await place(custY.client, shopA.shopId, [
      { shop_product_id: shopA.products[1].shopProductId, qty: 1 },
    ]);
    const orderId = (data as { order_id: string }).order_id;
    const own = await custY.client.from('customer_orders').select('id').eq('id', orderId);
    expect(own.data).toHaveLength(1);
    const other = await custX.client.from('customer_orders').select('id').eq('id', orderId);
    expect(other.data).toHaveLength(0);
    const items = await custX.client.from('customer_order_items').select('id').eq('order_id', orderId);
    expect(items.data).toHaveLength(0);
  });

  it('concurrent orders get different codes', async () => {
    const item = [{ shop_product_id: shopB.products[0].shopProductId, qty: 1 }];
    const results = await Promise.all([
      place(custX.client, shopB.shopId, item),
      place(custY.client, shopB.shopId, item),
      place(custX.client, shopB.shopId, item),
      place(custY.client, shopB.shopId, item),
    ]);
    for (const r of results) expect(r.error).toBeNull();
    const codes = results.map((r) => (r.data as { order_code: string }).order_code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
