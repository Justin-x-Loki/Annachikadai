/**
 * Shared helpers for integration tests against the hosted Supabase project.
 *
 * Usage:
 *   afterAll(cleanup);                       // always register this
 *   const shop = await createTestShop();     // { shopId, name, products: [{ productId, shopProductId, sku }] }
 *   const owner = await createOwner(shop.shopId);   // { userId, client } (signed in)
 *   const cust = await createCustomer();            // { userId, client } (anonymous)
 *
 * Everything created through these helpers is tracked in a registry and removed by cleanup().
 * Only rows created here (and shops flagged is_test) are ever deleted; real shops are untouched.
 * Rows you insert yourself via adminClient() that hang off a test shop (bills, orders, stock
 * movements...) are removed by FK cascade when the test shop is deleted; customer_orders/bills
 * reference users, so users are deleted first, then shops.
 */
import { randomBytes } from 'node:crypto';
import { config } from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

config({ path: '.env', quiet: true });
config({ path: '.env.local', override: true, quiet: true });

// Loose typing on purpose: src/lib/database.types.ts is generated and may lag the schema.
export type TestClient = SupabaseClient;

export interface TestProduct {
  productId: string;
  shopProductId: string;
  sku: string;
}
export interface TestShop {
  shopId: string;
  name: string;
  products: TestProduct[];
}
export interface TestUser {
  userId: string;
  client: TestClient;
}

function env(name: string): string {
  const source: Record<string, string | undefined> = process.env;
  const v = source[name];
  if (!v) throw new Error(`Missing env var ${name} (check .env / .env.local)`);
  return v;
}

const authOpts = { auth: { persistSession: false, autoRefreshToken: false } } as const;

let admin: TestClient | undefined;

/** Service-role client (bypasses RLS). Singleton. */
export function adminClient(): TestClient {
  admin ??= createClient(env('EXPO_PUBLIC_SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), authOpts);
  return admin;
}

/** Fresh publishable-key client with no session. */
export function anonClient(): TestClient {
  return createClient(env('EXPO_PUBLIC_SUPABASE_URL'), env('EXPO_PUBLIC_SUPABASE_ANON_KEY'), authOpts);
}

const registry = {
  userIds: new Set<string>(),
  shopIds: new Set<string>(),
  productIds: new Set<string>(),
  distributorIds: new Set<string>(),
};

function rand(bytes = 4): string {
  return randomBytes(bytes).toString('hex');
}

/**
 * Inserts an is_test shop with two test products (sku `test-<rand>-N`) stocked via shop_products.
 * Stock is 100 units each; prices 5000 and 12000 paise.
 */
export async function createTestShop(opts: { name?: string } = {}): Promise<TestShop> {
  const db = adminClient();
  const tag = rand();
  const name = opts.name ?? `Test Shop ${tag}`;

  const { data: shop, error: shopErr } = await db
    .from('shops')
    .insert({ name, area: 'Test Area', upi_vpa: `test-${tag}@upi`, is_test: true })
    .select('id')
    .single();
  if (shopErr || !shop) throw new Error(`createTestShop shop insert: ${shopErr?.message}`);
  registry.shopIds.add(shop.id as string);

  const prodRows = [1, 2].map((n) => ({
    sku: `test-${tag}-${n}`,
    name: `Test Product ${tag} ${n}`,
    category: 'test',
    pack_size: n,
    unit: 'kg',
    is_loose: false,
    mrp_paise: n === 1 ? 5000 : 12000,
  }));
  const { data: prods, error: prodErr } = await db.from('products').insert(prodRows).select('id, sku, mrp_paise');
  if (prodErr || !prods) throw new Error(`createTestShop products insert: ${prodErr?.message}`);
  for (const p of prods) registry.productIds.add(p.id as string);

  const { data: sps, error: spErr } = await db
    .from('shop_products')
    .insert(prods.map((p) => ({ shop_id: shop.id, product_id: p.id, price_paise: p.mrp_paise, stock: 100 })))
    .select('id, product_id');
  if (spErr || !sps) throw new Error(`createTestShop shop_products insert: ${spErr?.message}`);

  const products: TestProduct[] = prods.map((p) => ({
    productId: p.id as string,
    sku: p.sku as string,
    shopProductId: sps.find((s) => s.product_id === p.id)!.id as string,
  }));
  return { shopId: shop.id as string, name, products };
}

/** Creates an owner auth user (app_metadata role/shop_id) and returns a signed-in client. */
export async function createOwner(shopId: string): Promise<TestUser> {
  const email = `test-owner-${rand()}@annachikadai.test`;
  const password = `Pw-${rand(8)}-Aa1!`;
  const { data, error } = await adminClient().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { role: 'owner', shop_id: shopId },
  });
  if (error || !data.user) throw new Error(`createOwner: ${error?.message}`);
  registry.userIds.add(data.user.id);

  const client = anonClient();
  const { error: signErr } = await client.auth.signInWithPassword({ email, password });
  if (signErr) throw new Error(`createOwner sign-in: ${signErr.message}`);
  return { userId: data.user.id, client };
}

/**
 * Distributor mode (0023): a test distributor linked (as primary) to the given shops, selling every
 * product of those shops at `pct` of its MRP (default 80%).
 */
export async function createDistributor(shops: TestShop[], pct = 0.8): Promise<{ distributorId: string; upi: string }> {
  const db = adminClient();
  const tag = rand();
  const upi = `dist-${tag}@upi`;
  const { data, error } = await db
    .from('distributors')
    .insert({ name: `Test Distributor ${tag}`, area: 'Test Area', upi_vpa: upi })
    .select('id')
    .single();
  if (error || !data) throw new Error(`createDistributor: ${error?.message}`);
  const distributorId = data.id as string;
  registry.distributorIds.add(distributorId);
  const links = shops.map((s) => ({ shop_id: s.shopId, distributor_id: distributorId, is_primary: true }));
  const { error: lErr } = await db.from('shop_distributors').insert(links);
  if (lErr) throw new Error(`createDistributor links: ${lErr.message}`);
  const productIds = [...new Set(shops.flatMap((s) => s.products.map((p) => p.productId)))];
  const { data: prods, error: pErr } = await db.from('products').select('id, mrp_paise').in('id', productIds);
  if (pErr || !prods) throw new Error(`createDistributor products: ${pErr?.message}`);
  const { error: dpErr } = await db
    .from('distributor_products')
    .insert(prods.map((p) => ({ distributor_id: distributorId, product_id: p.id, price_paise: Math.round((p.mrp_paise as number) * pct) })));
  if (dpErr) throw new Error(`createDistributor prices: ${dpErr.message}`);
  return { distributorId, upi };
}

/** A distributor auth user (app_metadata role 'distributor') with a signed-in client. */
export async function createDistributorUser(distributorId: string): Promise<TestUser> {
  const email = `test-dist-${rand()}@annachikadai.test`;
  const password = `Pw-${rand(8)}-Aa1!`;
  const { data, error } = await adminClient().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { role: 'distributor', distributor_id: distributorId },
  });
  if (error || !data.user) throw new Error(`createDistributorUser: ${error?.message}`);
  registry.userIds.add(data.user.id);
  const client = anonClient();
  const { error: signErr } = await client.auth.signInWithPassword({ email, password });
  if (signErr) throw new Error(`createDistributorUser sign-in: ${signErr.message}`);
  return { userId: data.user.id, client };
}

/**
 * Anonymous sign-in (a customer). Pass `data` to simulate hostile user_metadata at signup;
 * it must never affect role/shop.
 */
export async function createCustomer(data?: Record<string, unknown>): Promise<TestUser> {
  const client = anonClient();
  const { data: res, error } = await client.auth.signInAnonymously(data ? { options: { data } } : undefined);
  if (error || !res.user) throw new Error(`createCustomer (is anonymous sign-in enabled?): ${error?.message}`);
  registry.userIds.add(res.user.id);
  return { userId: res.user.id, client };
}

/**
 * Deletes every tracked user, then test shops (cascades shop_products, bills, orders, stock
 * movements), then test products. Safe after partial failures; never throws, never touches
 * non-test shops (shop deletes are additionally constrained by is_test = true).
 */
export async function cleanup(): Promise<void> {
  const db = adminClient();
  const errors: string[] = [];
  for (const id of registry.userIds) {
    const { error } = await db.auth.admin.deleteUser(id);
    if (error && !/not found/i.test(error.message)) errors.push(`user ${id}: ${error.message}`);
  }
  registry.userIds.clear();

  if (registry.shopIds.size) {
    const shopIds = [...registry.shopIds];
    // Bills and orders first: a shop delete cascades to shop_products in a separate step from
    // bills, and bill_items / stock_movements / customer_order_items → shop_products is NO ACTION,
    // so deleting a shop that has bills fails unless they are gone already. Scoped to is_test shops.
    const { data: testShops } = await db.from('shops').select('id').in('id', shopIds).eq('is_test', true);
    const ids = (testShops ?? []).map((s) => s.id as string);
    if (ids.length) {
      for (const table of ['bills', 'customer_orders', 'stock_movements', 'supply_orders'] as const) {
        const { error } = await db.from(table).delete().in('shop_id', ids);
        if (error) errors.push(`${table}: ${error.message}`);
      }
    }
    const { error } = await db.from('shops').delete().in('id', shopIds).eq('is_test', true);
    if (error) errors.push(`shops: ${error.message}`);
    registry.shopIds.clear();
  }
  if (registry.distributorIds.size) {
    // Cascades shop_distributors, distributor_products and any supply orders left.
    const { error } = await db.from('distributors').delete().in('id', [...registry.distributorIds]);
    if (error) errors.push(`distributors: ${error.message}`);
    registry.distributorIds.clear();
  }
  if (registry.productIds.size) {
    const { error } = await db
      .from('products')
      .delete()
      .in('id', [...registry.productIds])
      .like('sku', 'test-%');
    if (error) errors.push(`products: ${error.message}`);
    registry.productIds.clear();
  }
  if (errors.length) console.warn(`cleanup issues:\n${errors.join('\n')}`);
}
