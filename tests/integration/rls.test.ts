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
let custX: TestUser;
let custY: TestUser;
let billA: string;
let billB: string;
let orderX: string; // customer X at shop A
let orderY: string; // customer Y at shop A
let orderB: string; // customer Y at shop B

async function insertBill(shopId: string, billNo: number): Promise<string> {
  const { data, error } = await admin
    .from('bills')
    .insert({ shop_id: shopId, client_bill_id: crypto.randomUUID(), bill_no: billNo, total_paise: 100 })
    .select('id')
    .single();
  if (error) throw new Error(`insertBill: ${error.message}`);
  return data.id as string;
}

async function insertOrder(shopId: string, customerId: string, code: string): Promise<string> {
  const { data, error } = await admin
    .from('customer_orders')
    .insert({ shop_id: shopId, customer_id: customerId, order_code: code, total_paise: 100 })
    .select('id')
    .single();
  if (error) throw new Error(`insertOrder: ${error.message}`);
  return data.id as string;
}

beforeAll(async () => {
  shopA = await createTestShop();
  shopB = await createTestShop();
  ownerA = await createOwner(shopA.shopId);
  ownerB = await createOwner(shopB.shopId);
  custX = await createCustomer();
  custY = await createCustomer();
  billA = await insertBill(shopA.shopId, 1);
  billB = await insertBill(shopB.shopId, 1);
  orderX = await insertOrder(shopA.shopId, custX.userId, '1111');
  orderY = await insertOrder(shopA.shopId, custY.userId, '2222');
  orderB = await insertOrder(shopB.shopId, custY.userId, '3333');
});

afterAll(cleanup);

describe('owner isolation', () => {
  it('owner A reads own bills/orders but not shop B', async () => {
    const own = await ownerA.client.from('bills').select('id');
    expect(own.error).toBeNull();
    expect(own.data?.map((r) => r.id)).toEqual([billA]);

    const other = await ownerA.client.from('bills').select('id').eq('id', billB);
    expect(other.error).toBeNull();
    expect(other.data).toEqual([]);

    const orders = await ownerA.client.from('customer_orders').select('id');
    expect(orders.error).toBeNull();
    const ids = orders.data?.map((r) => r.id) ?? [];
    expect(ids).toEqual(expect.arrayContaining([orderX, orderY]));
    expect(ids).not.toContain(orderB);

    const b = await ownerB.client.from('bills').select('id');
    expect(b.data?.map((r) => r.id)).toEqual([billB]);
  });
});

describe('customer isolation', () => {
  it('customers see only their own orders; the owner sees both', async () => {
    const x = await custX.client.from('customer_orders').select('id');
    expect(x.error).toBeNull();
    expect(x.data?.map((r) => r.id)).toEqual([orderX]);

    const y = await custY.client.from('customer_orders').select('id');
    expect(y.error).toBeNull();
    expect((y.data ?? []).map((r) => r.id).sort()).toEqual([orderY, orderB].sort());

    const o = await ownerA.client.from('customer_orders').select('id');
    expect(o.data?.map((r) => r.id)).toEqual(expect.arrayContaining([orderX, orderY]));
  });
});

describe('no direct writes', () => {
  it('owner cannot insert bills, customer_orders or stock_movements', async () => {
    const bill = await ownerA.client
      .from('bills')
      .insert({ shop_id: shopA.shopId, client_bill_id: crypto.randomUUID(), bill_no: 2, total_paise: 1 });
    expect(bill.error?.code).toBe('42501');

    const order = await ownerA.client
      .from('customer_orders')
      .insert({ shop_id: shopA.shopId, customer_id: custX.userId, order_code: '9999', total_paise: 1 });
    expect(order.error?.code).toBe('42501');

    const mv = await ownerA.client.from('stock_movements').insert({
      shop_id: shopA.shopId,
      shop_product_id: shopA.products[0]!.shopProductId,
      delta: 1,
      type: 'receipt',
    });
    expect(mv.error?.code).toBe('42501');
  });

  it('owner cannot update stock directly', async () => {
    const sp = shopA.products[0]!.shopProductId;
    const res = await ownerA.client.from('shop_products').update({ stock: 999 }).eq('id', sp);
    expect(res.error?.code).toBe('42501');
    const { data } = await admin.from('shop_products').select('stock').eq('id', sp).single();
    expect(Number(data?.stock)).toBe(100);
  });
});

describe('role and shop come only from app_metadata', () => {
  it('anonymous sign-in with hostile user_metadata is still a customer', async () => {
    const hostile = await createCustomer({ role: 'owner', shop_id: shopA.shopId });
    const { data } = await admin.from('profiles').select('role, shop_id').eq('user_id', hostile.userId).single();
    expect(data).toEqual({ role: 'customer', shop_id: null });

    const bills = await hostile.client.from('bills').select('id');
    expect(bills.error).toBeNull();
    expect(bills.data).toEqual([]);
  });

  it('customer cannot change profiles.role', async () => {
    const res = await custX.client.from('profiles').update({ role: 'owner' }).eq('user_id', custX.userId).select();
    // No UPDATE grant: permission denied (or, if ever relaxed, 0 rows).
    expect(res.error !== null || (res.data ?? []).length === 0).toBe(true);
    const { data } = await admin.from('profiles').select('role, shop_id').eq('user_id', custX.userId).single();
    expect(data).toEqual({ role: 'customer', shop_id: null });
  });

  it('owner sign-in gets an owner profile with the right shop', async () => {
    const { data, error } = await ownerA.client.from('profiles').select('role, shop_id').eq('user_id', ownerA.userId);
    expect(error).toBeNull();
    expect(data).toEqual([{ role: 'owner', shop_id: shopA.shopId }]);
  });

  it('app_metadata updates re-sync the profile', async () => {
    const u = await createCustomer();
    const { error } = await admin.auth.admin.updateUserById(u.userId, {
      app_metadata: { role: 'owner', shop_id: shopB.shopId },
    });
    expect(error).toBeNull();
    const { data } = await admin.from('profiles').select('role, shop_id').eq('user_id', u.userId).single();
    expect(data).toEqual({ role: 'owner', shop_id: shopB.shopId });
  });
});

describe('catalogue and voice events', () => {
  it('customer reads shops, products and shop_products', async () => {
    const s = await custX.client.from('shops').select('id').eq('id', shopA.shopId);
    expect(s.data).toHaveLength(1);
    const p = await custX.client.from('products').select('id').eq('id', shopA.products[0]!.productId);
    expect(p.data).toHaveLength(1);
    const sp = await custX.client.from('shop_products').select('id').eq('shop_id', shopA.shopId);
    expect(sp.data).toHaveLength(shopA.products.length);
  });

  it('customer can insert a voice event for self, not for another user', async () => {
    const row = { shop_id: shopA.shopId, mode: 'customer', transcript: 'rendu kilo sakkarai' };
    const mine = await custX.client.from('voice_events').insert({ ...row, user_id: custX.userId });
    expect(mine.error).toBeNull();

    const theirs = await custX.client.from('voice_events').insert({ ...row, user_id: custY.userId });
    expect(theirs.error).not.toBeNull();

    const read = await custX.client.from('voice_events').select('id');
    expect(read.error).not.toBeNull(); // no SELECT grant
  });
});
