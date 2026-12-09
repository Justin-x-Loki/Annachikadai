// Seeds the hosted Supabase project with the demo dataset (3 Chennai shops, products, rates,
// stock, aliases, demo owner logins). Idempotent: a second run changes nothing.
//   npm run seed                  load / top up the demo data
//   npm run seed -- --reset-demo  also wipe demo bills/orders/learned aliases and restore stock + prices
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
    if (!e) ins++;
    else if (
      e.name === s.name && e.area === s.area && e.upi_vpa === s.upi_vpa &&
      sameArray(e.languages, s.languages) && e.is_test === false
    ) continue;
    else upd++;
    todo.push({ ...s });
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

async function seedShopProducts(productIds: Map<string, string>) {
  const existing = new Map(
    (await fetchAll('shop_products', '*', (q) => q.in('shop_id', [...DEMO_SHOP_IDS]))).map((r) => [
      `${r.shop_id}|${r.product_id}`,
      r,
    ]),
  );
  const inserts: Row[] = [];
  const updates: Row[] = [];
  for (const sp of buildShopProducts()) {
    const product_id = productIds.get(sp.sku)!;
    const e = existing.get(`${sp.shop_id}|${product_id}`);
    if (!e) {
      inserts.push({
        shop_id: sp.shop_id, product_id, price_paise: sp.price_paise, stock: sp.stock,
        reorder_level: sp.reorder_level,
      });
    } else if (resetDemo) {
      if (e.price_paise !== sp.price_paise || Number(e.stock) !== sp.stock || Number(e.reorder_level) !== sp.reorder_level) {
        updates.push({
          shop_id: sp.shop_id, product_id, price_paise: sp.price_paise, stock: sp.stock,
          reorder_level: sp.reorder_level,
        });
      }
    } else if (e.price_paise !== sp.price_paise) {
      // Catalogue price only: never overwrite stock (sales may have happened).
      updates.push({
        shop_id: sp.shop_id, product_id, price_paise: sp.price_paise, stock: e.stock,
        reorder_level: e.reorder_level,
      });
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
