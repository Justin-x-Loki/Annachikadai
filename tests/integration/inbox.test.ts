// Owner inbox RPCs (0008: mark_order_ready, pickup_order) and owner-side realtime.
// Orders are created with the admin client so these tests do not depend on place_order.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CustomerOrder, CustomerOrderItem } from '../../supabase/functions/_shared/contracts/types.ts';

import {
  adminClient,
  cleanup,
  createCustomer,
  createOwner,
  createTestShop,
  type TestShop,
  type TestUser,
} from './helpers.ts';

afterAll(cleanup);

let shopA: TestShop;
let shopB: TestShop;
let ownerA: TestUser;
let ownerB: TestUser;
let customer: TestUser;
let seq = 0;

/** Unique 4-digit code per call, so active-code uniqueness never collides. */
function nextCode(): string {
  seq += 1;
  return String(7000 + seq);
}

async function insertOrder(shop: TestShop, opts: { status?: string; code?: string } = {}) {
  const db = adminClient();
  const code = opts.code ?? nextCode();
  const status = opts.status ?? 'placed';
  const p1 = shop.products[0];
  const p2 = shop.products[1];
  const { data: order, error } = await db
    .from('customer_orders')
    .insert({
      shop_id: shop.shopId,
      customer_id: customer.userId,
      order_code: code,
      status,
      total_paise: 2 * 5000 + 12000,
      ...(status === 'completed' ? { completed_at: new Date().toISOString() } : {}),
    })
    .select('id')
    .single();
  if (error || !order) throw new Error(`insertOrder: ${error?.message}`);
  const { error: itemErr } = await db.from('customer_order_items').insert([
    { order_id: order.id, shop_product_id: p1.shopProductId, name: 'Item one', qty: 2, unit: 'kg', rate_paise: 5000, amount_paise: 10000 },
    { order_id: order.id, shop_product_id: p2.shopProductId, name: 'Item two', qty: 1, unit: 'kg', rate_paise: 12000, amount_paise: 12000 },
  ]);
  if (itemErr) throw new Error(`insertOrder items: ${itemErr.message}`);
  return { id: order.id as string, code };
}

async function getOrder(id: string) {
  const { data, error } = await adminClient().from('customer_orders').select('*').eq('id', id).single();
  if (error) throw error;
  return data;
}

beforeAll(async () => {
  shopA = await createTestShop();
  shopB = await createTestShop();
  ownerA = await createOwner(shopA.shopId);
  ownerB = await createOwner(shopB.shopId);
  customer = await createCustomer();
});

describe('mark_order_ready', () => {
  it('marks a placed order ready by code, idempotently', async () => {
    const o = await insertOrder(shopA);
    const first = await ownerA.client.rpc('mark_order_ready', { p_order_code: o.code });
    expect(first.error).toBeNull();
    expect(first.data).toEqual({ order_id: o.id, order_code: o.code, status: 'ready' });

    const row = await getOrder(o.id);
    expect(row.status).toBe('ready');
    expect(row.ready_at).toBeTruthy();

    const second = await ownerA.client.rpc('mark_order_ready', { p_order_code: o.code });
    expect(second.error).toBeNull();
    expect(second.data).toEqual({ order_id: o.id, order_code: o.code, status: 'ready' });
    expect((await getOrder(o.id)).ready_at).toBe(row.ready_at);
  });

  it('errors for an unknown code', async () => {
    const res = await ownerA.client.rpc('mark_order_ready', { p_order_code: '0000' });
    expect(res.error).not.toBeNull();
    expect(res.error?.message).toMatch(/no active order/i);
  });

  it("another shop's owner cannot mark it", async () => {
    const o = await insertOrder(shopA);
    const res = await ownerB.client.rpc('mark_order_ready', { p_order_code: o.code });
    expect(res.error).not.toBeNull();
    expect((await getOrder(o.id)).status).toBe('placed');
  });

  it('a customer cannot call it', async () => {
    const o = await insertOrder(shopA);
    const res = await customer.client.rpc('mark_order_ready', { p_order_code: o.code });
    expect(res.error).not.toBeNull();
    expect((await getOrder(o.id)).status).toBe('placed');
  });

  it('cannot mark a completed order', async () => {
    const o = await insertOrder(shopA, { status: 'completed' });
    const res = await ownerA.client.rpc('mark_order_ready', { p_order_code: o.code });
    expect(res.error).not.toBeNull();
    expect((await getOrder(o.id)).status).toBe('completed');
  });
});

describe('pickup_order', () => {
  it('returns the order with items in the contract shape and does not change status', async () => {
    const o = await insertOrder(shopA);
    const res = await ownerA.client.rpc('pickup_order', { p_code: o.code });
    expect(res.error).toBeNull();
    const order = res.data as CustomerOrder & { items: CustomerOrderItem[] };
    expect(Object.keys(order).sort()).toEqual(
      [
        'completed_at',
        'created_at',
        'customer_id',
        'id',
        'items',
        'order_code',
        'ready_at',
        'shop_id',
        'status',
        'total_paise',
      ].sort(),
    );
    expect(order).toMatchObject({
      id: o.id,
      shop_id: shopA.shopId,
      customer_id: customer.userId,
      order_code: o.code,
      status: 'placed',
      total_paise: 22000,
      ready_at: null,
      completed_at: null,
    });
    expect(order.items).toHaveLength(2);
    for (const item of order.items) {
      expect(Object.keys(item).sort()).toEqual(
        ['amount_paise', 'id', 'name', 'order_id', 'qty', 'rate_paise', 'shop_product_id', 'unit'].sort(),
      );
      expect(item.order_id).toBe(o.id);
      expect(typeof item.qty).toBe('number');
    }
    expect(order.items.map((i) => i.name).sort()).toEqual(['Item one', 'Item two']);
    expect((await getOrder(o.id)).status).toBe('placed');
  });

  it('works for a ready order', async () => {
    const o = await insertOrder(shopA, { status: 'ready' });
    const res = await ownerA.client.rpc('pickup_order', { p_code: o.code });
    expect(res.error).toBeNull();
    expect((res.data as CustomerOrder).status).toBe('ready');
  });

  it('errors for an unknown code', async () => {
    const res = await ownerA.client.rpc('pickup_order', { p_code: '0000' });
    expect(res.error?.message).toMatch(/no active order/i);
  });

  it('cannot pick up a completed order', async () => {
    const o = await insertOrder(shopA, { status: 'completed' });
    const res = await ownerA.client.rpc('pickup_order', { p_code: o.code });
    expect(res.error).not.toBeNull();
  });

  it("another shop's owner cannot pick it up", async () => {
    const o = await insertOrder(shopA);
    const res = await ownerB.client.rpc('pickup_order', { p_code: o.code });
    expect(res.error).not.toBeNull();
  });

  it('a customer cannot call it', async () => {
    const o = await insertOrder(shopA);
    const res = await customer.client.rpc('pickup_order', { p_code: o.code });
    expect(res.error).not.toBeNull();
  });
});

describe('owner realtime', () => {
  it("receives INSERTs for its own shop's orders only", async () => {
    const client = ownerA.client;
    const events: { shop_id: string; order_code: string }[] = [];
    const channel = client.channel(`inbox-test-${Date.now()}`);
    // SUBSCRIBED fires before the postgres_changes listener is attached; wait for the system ack.
    let pgReady!: () => void;
    const ack = new Promise<void>((r) => (pgReady = r));
    channel.on('system', {}, (p: { extension?: string; status?: string }) => {
      if (p.extension === 'postgres_changes' && p.status === 'ok') pgReady();
    });
    channel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'customer_orders', filter: `shop_id=eq.${shopA.shopId}` },
      (p) => events.push(p.new as { shop_id: string; order_code: string }),
    );
    await new Promise<void>((resolve, reject) => {
      channel.subscribe((status, err) => {
        if (status === 'SUBSCRIBED') resolve();
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(err ?? new Error(status));
      });
    });
    await Promise.race([
      ack,
      new Promise((_, rej) => setTimeout(() => rej(new Error('no postgres_changes ack')), 10_000)),
    ]);

    try {
      const other = await insertOrder(shopB);
      const mine = await insertOrder(shopA);
      const deadline = Date.now() + 10_000;
      while (events.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      // Leave time for a wrongly delivered event from the other shop to show up.
      await new Promise((r) => setTimeout(r, 1500));
      expect(events.map((e) => e.order_code)).toEqual([mine.code]);
      expect(events.every((e) => e.shop_id === shopA.shopId)).toBe(true);
      expect(events.some((e) => e.order_code === other.code)).toBe(false);
    } finally {
      await client.removeChannel(channel);
    }
  });
});
