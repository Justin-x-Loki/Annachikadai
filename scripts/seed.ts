// Seeds the hosted Supabase project with the demo dataset (3 Chennai shops, products, rates,
// stock, aliases, demo owner logins). Idempotent: a second run changes nothing.
//   npm run seed                  load / top up the demo data
//   npm run seed -- --reset-demo  also wipe demo bills/orders/learned aliases and restore stock + prices
//                                 (+ shop names / demo UPI IDs, and fresh expiry dates on 8 perishables per shop)
//   npm run seed -- --reset-demo --reset-onboarding
//                                 also clear each demo shop's language choice, so the first-run screen shows
// Both also load the SIMULATED sales history (last 400 days, supabase/seed/history.ts) and yesterday's
// simulated bills that the owner briefing reads. They need migration 0011; without it they are skipped.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from 'dotenv';

import {
  addDays,
  ALIASES,
  buildSalesHistory,
  buildShopProducts,
  buildYesterdayBills,
  DEMO_SHOP_IDS,
  DEMO_SHOPS,
  buildExpiries,
  buildDistributorProducts,
  DEMO_DISTRIBUTOR,
  DEMO_DISTRIBUTOR_ID,
  DEMO_SHOP_DISTRIBUTORS,
  HISTORY_DAYS,
  PRODUCTS,
} from '../supabase/seed/index.ts';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

type Row = Record<string, unknown>;

function need(name: string, value: string | undefined): string {
  if (!value) {
    console.error(`Missing required env var ${name}. Set it in .env / .env.local (never print or commit keys).`);
    process.exit(1);
  }
  return value;
}

const env = process.env;
const url = need('EXPO_PUBLIC_SUPABASE_URL', env.EXPO_PUBLIC_SUPABASE_URL);
const serviceKey = need('SUPABASE_SERVICE_ROLE_KEY', env.SUPABASE_SERVICE_ROLE_KEY);
const emailPrefix = need('EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX', env.EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX);
const ownerPassword = need('EXPO_PUBLIC_DEMO_OWNER_PASSWORD', env.EXPO_PUBLIC_DEMO_OWNER_PASSWORD);
const publishableKey = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
const resetDemo = process.argv.includes('--reset-demo');
const resetOnboarding = resetDemo && process.argv.includes('--reset-onboarding');

const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const summary: Record<string, { inserted: number; updated: number }> = {};
const bump = (k: string, inserted: number, updated: number) => {
  const s = (summary[k] ??= { inserted: 0, updated: 0 });
  s.inserted += inserted;
  s.updated += updated;
};

function fail(what: string, error: { message: string } | null): asserts error is null {
  if (error) {
    console.error(`${what} failed: ${error.message}`);
    process.exit(1);
  }
}

async function fetchAll(
  table: string,
  columns: string,
  filter?: (q: any) => any,
  orderBy = 'id',
): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from(table).select(columns).order(orderBy).range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    fail(`select ${table}`, error);
    out.push(...(data as unknown as Row[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

const sameArray = (a: unknown, b: unknown[]) =>
  Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

async function seedShops() {
  const existing = new Map((await fetchAll('shops', '*')).map((r) => [r.id as string, r]));
  const todo: Row[] = [];
  let ins = 0;
  let upd = 0;
  for (const s of DEMO_SHOPS) {
    const e = existing.get(s.id);
    // The owner may have set their own shop name / UPI ID in Settings (0015): only a reset or a
    // first insert writes the demo values.
    const row: Row = e && !resetDemo ? { ...s, name: e.name, upi_vpa: e.upi_vpa } : { ...s };
    if (resetOnboarding) Object.assign(row, { ui_language: null, onboarded_at: null });
    if (!e) ins++;
    else if (
      e.name === row.name && e.area === s.area && e.upi_vpa === row.upi_vpa &&
      sameArray(e.languages, s.languages) && e.is_test === false &&
      !(resetOnboarding && (e.ui_language != null || e.onboarded_at != null))
    ) continue;
    else upd++;
    todo.push(row);
  }
  if (todo.length) {
    const { error } = await db.from('shops').upsert(todo, { onConflict: 'id' });
    fail('upsert shops', error);
  }
  bump('shops', ins, upd);
}

async function seedProducts(): Promise<Map<string, string>> {
  const existing = new Map((await fetchAll('products', '*')).map((r) => [r.sku as string, r]));
  const todo: Row[] = [];
  let ins = 0;
  let upd = 0;
  for (const p of PRODUCTS) {
    const e = existing.get(p.sku);
    if (!e) ins++;
    else if (
      e.name === p.name && e.brand === p.brand && e.category === p.category &&
      (e.pack_size === null ? null : Number(e.pack_size)) === p.pack_size &&
      e.unit === p.unit && e.is_loose === p.is_loose && e.mrp_paise === p.mrp_paise
    ) continue;
    else upd++;
    todo.push({ ...p });
  }
  if (todo.length) {
    const { error } = await db.from('products').upsert(todo, { onConflict: 'sku' });
    fail('upsert products', error);
  }
  bump('products', ins, upd);
  const ids = new Map<string, string>();
  for (const r of await fetchAll('products', 'id, sku')) ids.set(r.sku as string, r.id as string);
  return ids;
}

/** True when migration 0016 (shop_products.expires_on) is applied. */
async function hasExpiryColumn(): Promise<boolean> {
  const { error } = await db.from('shop_products').select('expires_on').limit(1);
  if (!error) return true;
  if (/expires_on/.test(error.message) || error.code === '42703' || error.code === 'PGRST204') return false;
  fail('check shop_products.expires_on', error);
  return false;
}

async function seedShopProducts(productIds: Map<string, string>) {
  const existing = new Map(
    (await fetchAll('shop_products', '*', (q) => q.in('shop_id', [...DEMO_SHOP_IDS]))).map((r) => [
      `${r.shop_id}|${r.product_id}`,
      r,
    ]),
  );
  const rows = buildShopProducts();
  // Expiry dates (0016): written on insert and on --reset-demo, relative to today (IST).
  const withExpiry = await hasExpiryColumn();
  if (!withExpiry) console.warn('  shop_products.expires_on missing (migration 0016): expiry dates skipped');
  const expiry = new Map(
    withExpiry ? buildExpiries(rows, istToday()).map((x) => [`${x.shop_id}|${x.sku}`, x.expires_on]) : [],
  );
  const inserts: Row[] = [];
  const updates: Row[] = [];
  for (const sp of rows) {
    const product_id = productIds.get(sp.sku)!;
    const e = existing.get(`${sp.shop_id}|${product_id}`);
    const exp = expiry.get(`${sp.shop_id}|${sp.sku}`) ?? null;
    const base: Row = {
      shop_id: sp.shop_id, product_id, price_paise: sp.price_paise, stock: sp.stock,
      reorder_level: sp.reorder_level,
    };
    if (withExpiry) base.expires_on = exp;
    if (!e) {
      inserts.push(base);
    } else if (resetDemo) {
      if (
        e.price_paise !== sp.price_paise || Number(e.stock) !== sp.stock ||
        Number(e.reorder_level) !== sp.reorder_level || (withExpiry && (e.expires_on ?? null) !== exp)
      ) {
        updates.push(base);
      }
    } else if (e.price_paise !== sp.price_paise) {
      // Catalogue price only: never overwrite stock or expiry (sales may have happened).
      const row: Row = { ...base, stock: e.stock, reorder_level: e.reorder_level };
      if (withExpiry) row.expires_on = e.expires_on ?? null;
      updates.push(row);
    }
  }
  const all = [...inserts, ...updates];
  for (let i = 0; i < all.length; i += 500) {
    const { error } = await db
      .from('shop_products')
      .upsert(all.slice(i, i + 500), { onConflict: 'shop_id,product_id' });
    fail('upsert shop_products', error);
  }
  bump('shop_products', inserts.length, updates.length);
  if (resetDemo) await rebuildBatches();
}

/** Stock by delivery (0021): after a reset every item is one batch, its stock with its date. */
async function rebuildBatches() {
  for (const shopId of DEMO_SHOP_IDS) {
    const { data, error } = await db.rpc('rebuild_stock_batches', { p_shop_id: shopId });
    if (error && (error.code === 'PGRST202' || error.code === '42883')) {
      console.warn('  rebuild_stock_batches missing (migration 0021): batches skipped');
      return;
    }
    fail('rebuild_stock_batches', error);
    console.log(`  stock batches: ${data} in shop ${shopId}`);
  }
}

async function seedAliases(productIds: Map<string, string>) {
  // Global aliases have shop_id null; select-then-insert (NULLS NOT DISTINCT key).
  const existing = new Set(
    (await fetchAll('aliases', 'phrase, product_id', (q) => q.is('shop_id', null))).map(
      (r) => `${r.phrase}|${r.product_id}`,
    ),
  );
  const todo: Row[] = [];
  for (const a of ALIASES) {
    const product_id = productIds.get(a.sku)!;
    if (existing.has(`${a.phrase}|${product_id}`)) continue;
    todo.push({ phrase: a.phrase, language: a.language, product_id, shop_id: null });
  }
  for (let i = 0; i < todo.length; i += 500) {
    const { error } = await db.from('aliases').insert(todo.slice(i, i + 500));
    fail('insert aliases', error);
  }
  bump('aliases', todo.length, 0);
}

/** Today's calendar date in the shops' time zone (IST, UTC+5:30). get_briefing uses the same. */
function istToday(): string {
  return new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

const isMissingTable = (e: { code?: string; message: string } | null) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || /sales_history/.test(e.message));

/**
 * Simulated daily sales for the last 400 days (deterministic per shop, product and date).
 * A shop whose newest day is already yesterday is left alone; otherwise its rows are rebuilt.
 * `--reset-demo` always rebuilds.
 */
async function seedSalesHistory(productIds: Map<string, string>) {
  const today = istToday();
  const yesterday = addDays(today, -1);
  const stale: string[] = [];
  for (const shopId of DEMO_SHOP_IDS) {
    const { data, error } = await db
      .from('sales_history')
      .select('day')
      .eq('shop_id', shopId)
      .order('day', { ascending: false })
      .limit(1);
    if (isMissingTable(error)) {
      console.warn('  sales_history: table not found. Apply migration 0011, then run the seed again. Skipped.');
      return;
    }
    fail('select sales_history', error);
    if (resetDemo || data?.[0]?.day !== yesterday) stale.push(shopId);
  }
  if (stale.length === 0) {
    bump('sales_history', 0, 0);
    return;
  }
  for (const shopId of stale) {
    const { error } = await db.from('sales_history').delete().eq('shop_id', shopId);
    fail('delete sales_history', error);
  }
  const rows = buildSalesHistory(today, HISTORY_DAYS)
    .filter((r) => stale.includes(r.shop_id))
    .map((r) => ({ shop_id: r.shop_id, product_id: productIds.get(r.sku)!, day: r.day, qty: r.qty }));
  const CHUNK = 2000;
  const chunks: Row[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK) chunks.push(rows.slice(i, i + CHUNK));
  // Four requests at a time: ~175,000 rows in about 90 requests.
  for (let i = 0; i < chunks.length; i += 4) {
    const results = await Promise.all(chunks.slice(i, i + 4).map((c) => db.from('sales_history').insert(c)));
    for (const r of results) fail('insert sales_history', r.error);
  }
  bump('sales_history', rows.length, 0);
}

/**
 * Yesterday's history as closed, paid bills, so the briefing's "yesterday" line has numbers on a
 * freshly reset demo. Bill ids are derived from shop + date: a second run inserts nothing.
 */
async function seedYesterdayBills(productIds: Map<string, string>) {
  const yesterday = addDays(istToday(), -1);
  const shopProductIds = new Map(
    (await fetchAll('shop_products', 'id, shop_id, product_id', (q) => q.in('shop_id', [...DEMO_SHOP_IDS]))).map((r) => [
      `${r.shop_id}|${r.product_id}`,
      r.id as string,
    ]),
  );
  let billsIn = 0;
  for (const shopId of DEMO_SHOP_IDS) {
    const bills = buildYesterdayBills(shopId, yesterday);
    const { data: have, error: haveError } = await db
      .from('bills')
      .select('client_bill_id')
      .in('client_bill_id', bills.map((b) => b.client_bill_id));
    fail('select bills', haveError);
    const existing = new Set((have ?? []).map((r) => r.client_bill_id as string));
    const todo = bills.filter((b) => !existing.has(b.client_bill_id));
    if (todo.length === 0) continue;
    const { data: inserted, error } = await db
      .from('bills')
      .insert(
        todo.map((b) => ({
          shop_id: b.shop_id,
          client_bill_id: b.client_bill_id,
          bill_no: b.bill_no,
          status: 'paid',
          total_paise: b.total_paise,
          payment_mode: b.payment_mode,
          created_at: b.created_at,
          paid_at: new Date(Date.parse(b.created_at) + 120_000).toISOString(),
        })),
      )
      .select('id, client_bill_id');
    fail('insert simulated bills', error);
    const billId = new Map((inserted ?? []).map((r) => [r.client_bill_id as string, r.id as string]));
    const items: Row[] = [];
    for (const b of todo) {
      for (const l of b.lines) {
        items.push({
          bill_id: billId.get(b.client_bill_id)!,
          shop_product_id: shopProductIds.get(`${shopId}|${productIds.get(l.sku)}`)!,
          name: l.name,
          qty: l.qty,
          unit: l.unit,
          rate_paise: l.rate_paise,
          amount_paise: l.amount_paise,
        });
      }
    }
    for (let i = 0; i < items.length; i += 500) {
      const { error: itemError } = await db.from('bill_items').insert(items.slice(i, i + 500));
      fail('insert simulated bill_items', itemError);
    }
    billsIn += todo.length;
  }
  bump('simulated bills (yesterday)', billsIn, 0);
}

async function findUserByEmail(email: string): Promise<{ id: string; app_metadata: Row } | null> {
  for (let page = 1; ; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    fail('list users', error);
    const hit = data.users.find((u) => u.email?.toLowerCase() === email);
    if (hit) return { id: hit.id, app_metadata: (hit.app_metadata ?? {}) as Row };
    if (data.users.length < 200) return null;
  }
}

async function passwordWorks(email: string): Promise<boolean> {
  if (!publishableKey) return false;
  const c: SupabaseClient = createClient(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: ownerPassword });
  return !error;
}

async function seedOwners() {
  const existingProfiles = new Map(
    (await fetchAll('profiles', '*', (q) => q.in('shop_id', [...DEMO_SHOP_IDS]), 'user_id')).map((r) => [r.user_id as string, r]),
  );
  for (let i = 0; i < DEMO_SHOPS.length; i++) {
    const shop = DEMO_SHOPS[i]!;
    const email = `${emailPrefix}-${i + 1}@annachikadai.test`.toLowerCase();
    const display_name = `${shop.name} (demo owner)`;
    const app_metadata = { role: 'owner', shop_id: shop.id };
    let userId: string;
    const found = await findUserByEmail(email);
    if (!found) {
      const { data, error } = await db.auth.admin.createUser({
        email, password: ownerPassword, email_confirm: true, app_metadata,
        user_metadata: { display_name },
      });
      fail(`create user ${email}`, error);
      userId = data.user.id;
      bump('owner users', 1, 0);
    } else {
      userId = found.id;
      const metaOk = found.app_metadata.role === 'owner' && found.app_metadata.shop_id === shop.id;
      if (!metaOk || !(await passwordWorks(email))) {
        const { error } = await db.auth.admin.updateUserById(userId, {
          password: ownerPassword, email_confirm: true, app_metadata, user_metadata: { display_name },
        });
        fail(`update user ${email}`, error);
        bump('owner users', 0, 1);
      }
    }
    const p = existingProfiles.get(userId);
    if (!p || p.role !== 'owner' || p.shop_id !== shop.id || p.display_name !== display_name) {
      const { error } = await db
        .from('profiles')
        .upsert({ user_id: userId, role: 'owner', shop_id: shop.id, display_name }, { onConflict: 'user_id' });
      fail('upsert profile', error);
      bump('profiles', p ? 0 : 1, p ? 1 : 0);
    }
  }
}

const isMissingSupply = (e: { code?: string; message: string } | null) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || /distributor|supply_orders/.test(e.message));

/**
 * Distributor mode (0023): the demo distributor, its link to every demo shop and its price list,
 * plus a demo login (same password as the owners). Skipped on a database without 0023.
 */
async function seedDistributor(productIds: Map<string, string>) {
  const { error: dErr } = await db.from('distributors').upsert(DEMO_DISTRIBUTOR, { onConflict: 'id' });
  if (isMissingSupply(dErr)) {
    console.warn('  distributors: table not found. Apply migration 0023, then run the seed again. Skipped.');
    return;
  }
  fail('upsert distributors', dErr);
  const { error: lErr } = await db
    .from('shop_distributors')
    .upsert(DEMO_SHOP_DISTRIBUTORS, { onConflict: 'shop_id,distributor_id' });
  fail('upsert shop_distributors', lErr);
  const prices = buildDistributorProducts().map((p) => ({
    distributor_id: DEMO_DISTRIBUTOR_ID,
    product_id: productIds.get(p.sku)!,
    price_paise: p.price_paise,
    active: true,
  }));
  for (let i = 0; i < prices.length; i += 500) {
    const { error } = await db
      .from('distributor_products')
      .upsert(prices.slice(i, i + 500), { onConflict: 'distributor_id,product_id' });
    fail('upsert distributor_products', error);
  }
  bump('distributor prices', 0, prices.length);

  const email = `${emailPrefix}-distributor@annachikadai.test`.toLowerCase();
  const display_name = `${DEMO_DISTRIBUTOR.name} (demo distributor)`;
  const app_metadata = { role: 'distributor', distributor_id: DEMO_DISTRIBUTOR_ID };
  const found = await findUserByEmail(email);
  let userId: string;
  if (!found) {
    const { data, error } = await db.auth.admin.createUser({
      email, password: ownerPassword, email_confirm: true, app_metadata, user_metadata: { display_name },
    });
    fail(`create user ${email}`, error);
    userId = data.user.id;
    bump('distributor users', 1, 0);
  } else {
    userId = found.id;
    const metaOk = found.app_metadata.role === 'distributor' && found.app_metadata.distributor_id === DEMO_DISTRIBUTOR_ID;
    if (!metaOk || !(await passwordWorks(email))) {
      const { error } = await db.auth.admin.updateUserById(userId, {
        password: ownerPassword, email_confirm: true, app_metadata, user_metadata: { display_name },
      });
      fail(`update user ${email}`, error);
      bump('distributor users', 0, 1);
    }
  }
  const { error: pErr } = await db.from('profiles').upsert(
    { user_id: userId, role: 'distributor', shop_id: null, distributor_id: DEMO_DISTRIBUTOR_ID, display_name },
    { onConflict: 'user_id' },
  );
  fail('upsert distributor profile', pErr);
}

async function resetDemoData() {
  // Safety: never touch is_test shops (demo shops are is_test = false by construction).
  const { data: shops, error } = await db.from('shops').select('id, is_test').in('id', [...DEMO_SHOP_IDS]);
  fail('check demo shops', error);
  if (shops.some((s) => s.is_test)) {
    console.error('Refusing to reset: a demo shop id is flagged is_test.');
    process.exit(1);
  }
  const ids = [...DEMO_SHOP_IDS];
  const del = async (label: string, table: string, apply: (q: any) => any) => {
    const { count, error: e } = await apply(db.from(table).delete({ count: 'exact' }));
    fail(`delete ${table}`, e);
    summary[label] = { inserted: 0, updated: 0 };
    console.log(`  reset: deleted ${count ?? 0} ${label}`);
  };
  await del('stock_movements', 'stock_movements', (q) => q.in('shop_id', ids));
  {
    // Distributor mode (0023): supply orders of the demo shops, and their last buying prices.
    const { error: e } = await db.from('supply_orders').delete().in('shop_id', ids);
    if (!isMissingSupply(e)) {
      fail('delete supply_orders', e);
      const { error: c } = await db.from('shop_products').update({ cost_paise: null }).in('shop_id', ids);
      fail('reset cost_paise', c);
      console.log('  reset: deleted supply orders');
    }
  }
  await del('bills (+items)', 'bills', (q) => q.in('shop_id', ids));
  await del('customer_orders (+items)', 'customer_orders', (q) => q.in('shop_id', ids));
  await del('learned aliases', 'aliases', (q) => q.in('shop_id', ids));
  // sales_history is rebuilt by seedSalesHistory (it deletes per shop before inserting).
}

async function main() {
  console.log(`Seeding ${new URL(url).host}${resetDemo ? ' (with --reset-demo)' : ''}`);
  if (resetDemo) await resetDemoData();
  await seedShops();
  const productIds = await seedProducts();
  await seedShopProducts(productIds);
  await seedAliases(productIds);
  await seedSalesHistory(productIds);
  await seedYesterdayBills(productIds);
  await seedOwners();
  await seedDistributor(productIds);
  let changes = 0;
  for (const [k, v] of Object.entries(summary)) {
    if (k.includes('(+') || k === 'learned aliases' || k === 'stock_movements') continue;
    console.log(`  ${k}: ${v.inserted} inserted, ${v.updated} updated`);
    changes += v.inserted + v.updated;
  }
  console.log(changes === 0 ? 'No changes: database already matches the seed.' : `Done: ${changes} row changes.`);
}

main().catch((e) => {
  console.error('Seed failed:', e instanceof Error ? e.message : e);
  process.exit(1);
});
