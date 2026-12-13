// Distributor mode (migration 0023) against the hosted project: ordering, ETA, dispatch, delivery
// moving stock, payment with return credit, swap / credit returns, illegal moves and RLS.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  adminClient,
  cleanup,
  createDistributor,
  createDistributorUser,
  createOwner,
  createTestShop,
  type TestShop,
  type TestUser,
} from './helpers';

const admin = adminClient();

let shopA: TestShop;
let shopB: TestShop;
let shopC: TestShop;
let ownerA: TestUser;
let ownerB: TestUser;
let ownerC: TestUser;
let dist: TestUser;
let otherDist: TestUser;
let distributorId: string;

const eta = () => new Date(Date.now() + 6 * 3_600_000).toISOString();

async function stockOf(shopProductId: string): Promise<number> {
  const { data, error } = await admin.from('shop_products').select('stock').eq('id', shopProductId).single();
  if (error) throw new Error(error.message);
  return Number(data.stock);
}

async function rpc<T = Record<string, unknown>>(user: TestUser, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await user.client.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function rpcError(user: TestUser, fn: string, args: Record<string, unknown>): Promise<string> {
  const { error } = await user.client.rpc(fn, args);
  expect(error).not.toBeNull();
  return error!.message;
}

type Order = { id: string; order_ref: string; status: string; total_paise: number; pay_status: string; payment_mode: string | null; credit_used_paise: number; items: { qty: number; unit_cost_paise: number; amount_paise: number; reason: string | null }[] };

const place = (owner: TestUser, shop: TestShop, over: Record<string, unknown> = {}) =>
  rpc<Order>(owner, 'place_supply_order', {
    p_client_order_id: crypto.randomUUID(),
    p_kind: 'restock',
    p_settle: null,
    p_items: [{ shop_product_id: shop.products[0]!.shopProductId, qty: 10 }],
    p_note: null,
    ...over,
  });

beforeAll(async () => {
  shopA = await createTestShop();
  shopB = await createTestShop();
  shopC = await createTestShop();
  ownerA = await createOwner(shopA.shopId);
  ownerB = await createOwner(shopB.shopId);
  ownerC = await createOwner(shopC.shopId);
  ({ distributorId } = await createDistributor([shopA, shopB]));
  const other = await createDistributor([shopC]);
  dist = await createDistributorUser(distributorId);
  otherDist = await createDistributorUser(other.distributorId);
});
afterAll(cleanup);

describe('profiles', () => {
  it('a distributor account gets the distributor role from app_metadata', async () => {
    const { data } = await dist.client.from('profiles').select('role, shop_id, distributor_id').single();
    expect(data).toEqual({ role: 'distributor', shop_id: null, distributor_id: distributorId });
  });
});

describe('restock: place -> accept -> dispatch -> deliver -> pay', () => {
  it('prices come from the price list; delivery adds stock and sets the buying price', async () => {
    const sp = shopA.products[0]!.shopProductId; // MRP 5000 -> buying 4000
    const before = await stockOf(sp);
    const placed = await place(ownerA, shopA);
    expect(placed).toMatchObject({ status: 'placed', total_paise: 40000, pay_status: 'unpaid' });
    expect(placed.order_ref).toMatch(/^SO-\d{5,}$/);
    expect(placed.items[0]).toMatchObject({ unit_cost_paise: 4000, amount_paise: 40000 });

    // The owner cannot pay before the distributor accepts, nor accept it himself.
    expect(await rpcError(ownerA, 'pay_supply_order', { p_order_id: placed.id, p_mode: 'cash', p_use_credit: true })).toMatch(/accept/);
    expect(await rpcError(ownerA, 'accept_supply_order', { p_order_id: placed.id, p_eta: eta() })).toMatch(/distributor only/);
    // Another distributor cannot see or touch it.
    expect(await rpcError(otherDist, 'accept_supply_order', { p_order_id: placed.id, p_eta: eta() })).toMatch(/not found/);

    const accepted = await rpc<Order & { eta: string }>(dist, 'accept_supply_order', { p_order_id: placed.id, p_eta: eta() });
    expect(accepted.status).toBe('accepted');
    expect(accepted.eta).toBeTruthy();
    expect(await rpcError(dist, 'accept_supply_order', { p_order_id: placed.id, p_eta: eta() })).toMatch(/only a new order/);

    expect((await rpc<Order>(dist, 'advance_supply_order', { p_order_id: placed.id })).status).toBe('dispatched');
    expect(await stockOf(sp)).toBe(before);
    expect((await rpc<Order>(dist, 'advance_supply_order', { p_order_id: placed.id })).status).toBe('delivered');
    expect(await stockOf(sp)).toBe(before + 10);
    expect(await rpcError(dist, 'advance_supply_order', { p_order_id: placed.id })).toMatch(/already delivered/);

    const { data: spRow } = await admin.from('shop_products').select('cost_paise').eq('id', sp).single();
    expect(spRow!.cost_paise).toBe(4000);
    const { data: moves } = await admin.from('stock_movements').select('delta, type, note').eq('supply_order_id', placed.id);
    expect(moves).toEqual([{ delta: 10, type: 'receipt', note: `Supply ${placed.order_ref}` }]);

    const paid = await rpc<Order>(ownerA, 'pay_supply_order', { p_order_id: placed.id, p_mode: 'upi', p_use_credit: true });
    expect(paid).toMatchObject({ pay_status: 'paid', payment_mode: 'upi', credit_used_paise: 0 });
    // Paying twice changes nothing.
    expect((await rpc<Order>(ownerA, 'pay_supply_order', { p_order_id: placed.id, p_mode: 'cash', p_use_credit: true })).payment_mode).toBe('upi');
  });

  it('a retried place with the same client id returns the same order', async () => {
    const id = crypto.randomUUID();
    const a = await place(ownerA, shopA, { p_client_order_id: id });
    const b = await place(ownerA, shopA, { p_client_order_id: id });
    expect(b.id).toBe(a.id);
  });

  it('the owner cancels only a new order; a rejected order cannot be advanced', async () => {
    const o = await place(ownerA, shopA);
    expect((await rpc<Order>(ownerA, 'cancel_supply_order', { p_order_id: o.id })).status).toBe('cancelled');
    const r = await place(ownerA, shopA);
    await rpc(dist, 'accept_supply_order', { p_order_id: r.id, p_eta: eta() });
    expect(await rpcError(ownerA, 'cancel_supply_order', { p_order_id: r.id })).toMatch(/only a new order/);
    expect((await rpc<Order & { reject_reason: string }>(dist, 'reject_supply_order', { p_order_id: r.id, p_reason: 'Out of stock' })).reject_reason).toBe('Out of stock');
    expect(await rpcError(dist, 'advance_supply_order', { p_order_id: r.id })).toMatch(/already rejected/);
  });

  it('an item the distributor does not sell is refused by name', async () => {
    const { data: prod } = await admin.from('products').select('name').eq('id', shopA.products[1]!.productId).single();
    await admin.from('distributor_products').update({ active: false }).eq('distributor_id', distributorId).eq('product_id', shopA.products[1]!.productId);
    const msg = await rpcError(ownerA, 'place_supply_order', {
      p_client_order_id: crypto.randomUUID(), p_kind: 'restock', p_settle: null,
      p_items: [{ shop_product_id: shopA.products[1]!.shopProductId, qty: 1 }], p_note: null,
    });
    expect(msg).toContain(prod!.name as string);
    await admin.from('distributor_products').update({ active: true }).eq('distributor_id', distributorId).eq('product_id', shopA.products[1]!.productId);
  });
});

describe('returns', () => {
  it('swap: the bad units go out and the same qty comes back (stock nets to zero, two ledger rows)', async () => {
    const sp = shopB.products[0]!.shopProductId;
    const before = await stockOf(sp);
    const o = await place(ownerB, shopB, { p_kind: 'return', p_settle: 'swap', p_items: [{ shop_product_id: sp, qty: 3, reason: 'damaged' }] });
    expect(o).toMatchObject({ pay_status: 'none', total_paise: 12000 });
    await rpc(dist, 'accept_supply_order', { p_order_id: o.id, p_eta: eta() });
    await rpc(dist, 'advance_supply_order', { p_order_id: o.id });
    await rpc(dist, 'advance_supply_order', { p_order_id: o.id });
    expect(await stockOf(sp)).toBe(before);
    const { data: moves } = await admin.from('stock_movements').select('delta').eq('supply_order_id', o.id).order('created_at');
    expect(moves!.map((m) => Number(m.delta)).sort()).toEqual([-3, 3]);
    expect(await rpcError(ownerB, 'pay_supply_order', { p_order_id: o.id, p_mode: 'cash', p_use_credit: true })).toMatch(/returns are not paid/);
  });

  it('expired qty must fit the expired batches', async () => {
    const sp = shopB.products[1]!.shopProductId;
    expect(
      await rpcError(ownerB, 'place_supply_order', {
        p_client_order_id: crypto.randomUUID(), p_kind: 'return', p_settle: 'credit',
        p_items: [{ shop_product_id: sp, qty: 2, reason: 'expired' }], p_note: null,
      }),
    ).toMatch(/expired/);
  });

  it('credit: stock goes down, the credit pays part of the next order', async () => {
    const sp = shopB.products[1]!.shopProductId; // MRP 12000 -> buying 9600
    // Mark the item's stock as expired yesterday (one literal batch with that date).
    const yesterday = new Date(Date.now() + 5.5 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
    const { error } = await admin.from('shop_products').update({ expires_on: yesterday }).eq('id', sp);
    expect(error).toBeNull();
    const before = await stockOf(sp);
    const ret = await place(ownerB, shopB, { p_kind: 'return', p_settle: 'credit', p_items: [{ shop_product_id: sp, qty: 2, reason: 'expired' }] });
    expect(ret.total_paise).toBe(19200);
    await rpc(dist, 'accept_supply_order', { p_order_id: ret.id, p_eta: eta() });
    await rpc(dist, 'advance_supply_order', { p_order_id: ret.id });
    await rpc(dist, 'advance_supply_order', { p_order_id: ret.id });
    expect(await stockOf(sp)).toBe(before - 2);
    expect((await rpc<{ credit_paise: number }>(ownerB, 'get_supply_credit', {})).credit_paise).toBe(19200);

    const next = await place(ownerB, shopB, { p_items: [{ shop_product_id: shopB.products[0]!.shopProductId, qty: 10 }] }); // 40000
    await rpc(dist, 'accept_supply_order', { p_order_id: next.id, p_eta: eta() });
    const paid = await rpc<Order>(ownerB, 'pay_supply_order', { p_order_id: next.id, p_mode: 'cash', p_use_credit: true });
    expect(paid).toMatchObject({ pay_status: 'paid', payment_mode: 'cash', credit_used_paise: 19200 });
    expect((await rpc<{ credit_paise: number }>(ownerB, 'get_supply_credit', {})).credit_paise).toBe(0);

    const summary = await rpc<{ received_paise: number; credit_issued_paise: number }>(dist, 'get_distributor_summary', {
      p_from: new Date(Date.now() - 3_600_000).toISOString(),
      p_to: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(summary.credit_issued_paise).toBeGreaterThanOrEqual(19200);
    expect(summary.received_paise).toBeGreaterThanOrEqual(40000 - 19200);
  });
});

describe('RLS', () => {
  it('each side sees only its own orders', async () => {
    await place(ownerA, shopA);
    const { data: seenByB } = await ownerB.client.from('supply_orders').select('shop_id');
    expect((seenByB ?? []).every((o) => o.shop_id === shopB.shopId)).toBe(true);
    const { data: seenByDist } = await dist.client.from('supply_orders').select('shop_id');
    expect(new Set((seenByDist ?? []).map((o) => o.shop_id))).toEqual(new Set([shopA.shopId, shopB.shopId]));
    const { data: seenByOther } = await otherDist.client.from('supply_orders').select('id');
    expect(seenByOther).toEqual([]);
    const { data: seenByC } = await ownerC.client.from('supply_orders').select('id');
    expect(seenByC).toEqual([]);
  });

  it('tables are read-only through the API', async () => {
    const { error } = await ownerA.client.from('supply_orders').update({ status: 'delivered' }).eq('shop_id', shopA.shopId).select();
    expect(error).not.toBeNull();
    const { error: e2 } = await dist.client.from('distributor_products').update({ price_paise: 1 }).eq('distributor_id', distributorId).select();
    expect(e2).not.toBeNull();
  });

  it('an owner sees its own distributor and price list, not another one', async () => {
    const { data: mine } = await ownerA.client.from('distributors').select('id');
    expect(mine!.map((d) => d.id)).toEqual([distributorId]);
    const { data: prices } = await ownerC.client.from('distributor_products').select('distributor_id');
    expect((prices ?? []).every((p) => p.distributor_id !== distributorId)).toBe(true);
  });
});
