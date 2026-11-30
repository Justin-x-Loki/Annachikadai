// Wave 0 spike (d): Realtime postgres_changes delivers only rows the subscriber may SELECT under RLS.
// Needs the temporary table public._spike_realtime (created and dropped by the orchestrator).
import 'dotenv/config';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL!;
const key = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;
const mk = () => createClient(url, key, { auth: { persistSession: false } });

async function signIn(c: SupabaseClient) {
  const { data, error } = await c.auth.signInAnonymously();
  if (error) throw error;
  return data.user!.id;
}

async function main() {
  const a = mk();
  const b = mk();
  const aId = await signIn(a);
  const bId = await signIn(b);
  const received: { owner_id: string; note: string; at: number }[] = [];

  let insertedAt = 0;
  const channel = a
    .channel('spike')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: '_spike_realtime' }, (p) => {
      const row = p.new as { owner_id: string; note: string };
      received.push({ ...row, at: Math.round(performance.now() - insertedAt) });
    });
  await new Promise<void>((resolve, reject) => {
    channel.subscribe((status, err) => {
      if (status === 'SUBSCRIBED') resolve();
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(err ?? new Error(status));
    });
  });

  insertedAt = performance.now();
  const e1 = (await b.from('_spike_realtime').insert({ note: 'from B' })).error;
  const e2 = (await a.from('_spike_realtime').insert({ note: 'from A' })).error;
  if (e1 || e2) throw e1 ?? e2;
  await new Promise((r) => setTimeout(r, 4000));

  console.log('A =', aId, '\nB =', bId);
  console.log('A received:', JSON.stringify(received));
  const onlyOwn = received.length === 1 && received[0].owner_id === aId;
  console.log(onlyOwn ? 'PASS: A got only its own row' : 'FAIL: unexpected events');
  await a.removeAllChannels();
  await a.auth.signOut();
  await b.auth.signOut();
  console.log(`anon users to clean up: ${aId}, ${bId}`);
  process.exit(onlyOwn ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
