// Spike (d), closed at the Wave 1.1 gate: Realtime postgres_changes on customer_orders and
// shop_products respects RLS. Needs 0003 (policies) + 0004 (publication) applied.
//
// Creates a disposable test shop (is_test = true), one owner and two anonymous customers,
// writes orders as the service role, checks who receives what, then deletes everything.
// Run: npx tsx scripts/spike-realtime.ts
import { config } from 'dotenv';

import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';

config({ path: '.env' });
config({ path: '.env.local' });

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const publishable = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !publishable || !secret) throw new Error('Missing EXPO_PUBLIC_SUPABASE_URL / ANON_KEY / SUPABASE_SERVICE_ROLE_KEY');

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, secret, opts);
const mk = () => createClient(url, publishable, opts);
const rand = () => Math.random().toString(36).slice(2, 10);

type Event = { table: string; type: string; id: string; customer_id?: string; status?: string; ms: number };

const userIds: string[] = [];
let shopId: string | null = null;
let productId: string | null = null;

async function subscribe(c: SupabaseClient, name: string, filter: string | undefined, sink: Event[], t0: () => number) {
  const ch: RealtimeChannel = c.channel(name);
  // `SUBSCRIBED` fires before the server has attached the postgres_changes listener; events
  // written in that gap are lost. Wait for the system "Subscribed to PostgreSQL" ack as well.
  let pgReady!: () => void;
  const pgAck = new Promise<void>((r) => (pgReady = r));
  ch.on('system', {}, (p: { extension?: string; status?: string }) => {
    if (process.env.SPIKE_DEBUG) console.log(`[${name} system]`, JSON.stringify(p));
    if (p.extension === 'postgres_changes' && p.status === 'ok') pgReady();
  });
  for (const table of ['customer_orders', 'shop_products']) {
    ch.on(
      'postgres_changes',
      { event: '*', schema: 'public', table, ...(filter && table === 'customer_orders' ? { filter } : {}) },
      (p) => {
        const row = p.new as { id: string; customer_id?: string; status?: string };
        sink.push({ table, type: p.eventType, id: row.id, customer_id: row.customer_id, status: row.status, ms: Math.round(performance.now() - t0()) });
      },
    );
  }
  await new Promise<void>((resolve, reject) => {
    ch.subscribe((status, err) => {
      if (status === 'SUBSCRIBED') resolve();
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(err ?? new Error(`${name}: ${status}`));
    });
  });
  await Promise.race([pgAck, new Promise((_, rej) => setTimeout(() => rej(new Error(`${name}: no postgres_changes ack`)), 10_000))]);
  return ch;
}

async function main() {
  // Test shop + product + shop_product (service role bypasses RLS).
  const shop = await admin
    .from('shops')
    .insert({ name: `RT spike ${rand()}`, area: 'Test', upi_vpa: 'test@upi', is_test: true })
    .select('id')
    .single();
  if (shop.error) throw shop.error;
  shopId = shop.data.id as string;
  const product = await admin
    .from('products')
    .insert({ sku: `test-rt-${rand()}`, name: 'RT Test Item 1 kg', category: 'test', pack_size: 1, unit: 'kg', mrp_paise: 1000 })
    .select('id')
    .single();
  if (product.error) throw product.error;
  productId = product.data.id as string;
  const sp = await admin
    .from('shop_products')
    .insert({ shop_id: shopId, product_id: productId, price_paise: 1000, stock: 10 })
    .select('id')
    .single();
  if (sp.error) throw sp.error;

  // Owner of the test shop (role from app_metadata → profiles via the 0002 trigger).
  const email = `test-owner-${rand()}@annachikadai.test`;
  const password = `Pw-${rand()}-${rand()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role: 'owner', shop_id: shopId } });
  if (created.error) throw created.error;
  userIds.push(created.data.user.id);
  const owner = mk();
  const signedIn = await owner.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw signedIn.error;

  const a = mk();
  const b = mk();
  const aId = (await a.auth.signInAnonymously()).data.user!.id;
  const bId = (await b.auth.signInAnonymously()).data.user!.id;
  userIds.push(aId, bId);

  let start = 0;
  const t0 = () => start;
  const got = { owner: [] as Event[], a: [] as Event[], b: [] as Event[] };
  await subscribe(owner, 'owner-inbox', process.env.SPIKE_NO_FILTER ? undefined : `shop_id=eq.${shopId}`, got.owner, t0);
  await subscribe(a, 'cust-a', undefined, got.a, t0);
  await subscribe(b, 'cust-b', undefined, got.b, t0);

  start = performance.now();
  const ins = await admin
    .from('customer_orders')
    .insert([
      { shop_id: shopId, customer_id: aId, order_code: '1111', total_paise: 1000 },
      { shop_id: shopId, customer_id: bId, order_code: '2222', total_paise: 2000 },
    ])
    .select('id, customer_id');
  if (ins.error) throw ins.error;
  const orderA = ins.data.find((o) => o.customer_id === aId)!.id as string;
  const upd = await admin.from('customer_orders').update({ status: 'ready', ready_at: new Date().toISOString() }).eq('id', orderA);
  if (upd.error) throw upd.error;
  const stock = await admin.from('shop_products').update({ stock: 9 }).eq('id', sp.data.id);
  if (stock.error) throw stock.error;
  await new Promise((r) => setTimeout(r, 5000));

  for (const [who, evs] of Object.entries(got)) console.log(who, JSON.stringify(evs));

  const orders = (evs: Event[]) => evs.filter((e) => e.table === 'customer_orders');
  const stockEvents = (evs: Event[]) => evs.filter((e) => e.table === 'shop_products');
  const checks: [string, boolean][] = [
    ['owner sees both inserts + the update', orders(got.owner).length === 3],
    ['A sees only own order (insert + ready)', orders(got.a).length === 2 && orders(got.a).every((e) => e.customer_id === aId)],
    ['A got the ready status', orders(got.a).some((e) => e.type === 'UPDATE' && e.status === 'ready')],
    ['B sees only own order (insert)', orders(got.b).length === 1 && orders(got.b)[0].customer_id === bId],
    ['customers receive stock updates', stockEvents(got.a).length === 1 && stockEvents(got.b).length === 1],
  ];
  for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
  const latencies = [...got.owner, ...got.a, ...got.b].map((e) => e.ms).sort((x, y) => x - y);
  console.log(`event latency ms (from first write): min ${latencies[0]}, max ${latencies.at(-1)}`);

  await Promise.all([owner, a, b].map((c) => c.removeAllChannels()));
  return checks.every(([, ok]) => ok);
}

async function cleanup() {
  if (shopId) await admin.from('shops').delete().eq('id', shopId); // cascades shop_products, orders
  if (productId) await admin.from('products').delete().eq('id', productId);
  for (const id of userIds) await admin.auth.admin.deleteUser(id);
}

main()
  .then(async (ok) => {
    await cleanup();
    process.exit(ok ? 0 : 1);
  })
  .catch(async (e) => {
    console.error(e);
    await cleanup();
    process.exit(1);
  });
