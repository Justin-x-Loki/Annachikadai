// Wave 0 spikes (a), (c), (e): call the deployed `voice` stub from Node with a real user JWT.
// Usage: npx tsx scripts/spike-voice.ts
// Signs in anonymously (creates one throwaway auth user; its id is printed for cleanup).
import 'dotenv/config';

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createClient } from '@supabase/supabase-js';

import { VoiceResponseSchema } from '../supabase/functions/_shared/contracts/voice.ts';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL!;
const key = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;
const supabase = createClient(url, key, { auth: { persistSession: false } });

async function call(body: Record<string, unknown>) {
  const t0 = performance.now();
  const { data, error, response } = await supabase.functions.invoke('voice', { body });
  const ms = Math.round(performance.now() - t0);
  const region = response?.headers.get('x-sb-edge-region') ?? null;
  if (error) throw new Error(`${error.message} ${await error.context?.text?.()}`);
  return { data, ms, region };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function main() {
  const { data: auth, error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
  console.log('anon user:', auth.user?.id);

  // Health: secrets present (booleans), models, shared import inside Deno.
  const health = await call({ spike: 'health' });
  console.log('\n[health]', health.ms, 'ms', JSON.stringify(health.data), 'edge region:', health.region);

  // (e) cold vs warm on the stub path, and contract check.
  const stubBody = { mode: 'owner', shop_id: 'spike', text: 'Bill 1 rendu kilo sakkarai', context: { open_bills: [] } };
  const times: number[] = [];
  for (let i = 0; i < 6; i++) {
    const r = await call(stubBody);
    times.push(r.ms);
    if (i === 0) {
      const ok = VoiceResponseSchema.safeParse(r.data);
      console.log('\n[stub] contract valid:', ok.success, ok.success ? '' : ok.error.message);
    }
  }
  console.log('[stub] first call', times[0], 'ms; warm median', median(times.slice(1)), 'ms; all', times.join(', '));

  // (a) Sarvam STT with generated WAVs, two output modes.
  const dir = join(process.cwd(), 'e2e/fixtures/audio');
  const keyterms = ['Fortune', 'Surf Excel', 'Parle-G', 'Maggi', 'Amul', 'Aashirvaad', 'Tata'];
  for (const f of readdirSync(dir).filter((x: string) => x.endsWith('.wav'))) {
    const audio_base64 = readFileSync(join(dir, f)).toString('base64');
    for (const stt_mode of ['translit', 'codemix']) {
      const r = await call({ spike: 'stt', audio_base64, stt_mode, keyterms });
      const res = r.data as { status: number; ms: number; result: { transcript?: string; language_code?: string } | string };
      const out = typeof res.result === 'string' ? res.result.slice(0, 200) : res.result;
      console.log(
        `[stt] ${f.padEnd(22)} ${stt_mode.padEnd(8)} http=${res.status} sarvam=${res.ms}ms total=${r.ms}ms`,
        typeof out === 'string' ? out : `"${out.transcript}" (${out.language_code})`,
      );
    }
  }

  await supabase.auth.signOut();
  console.log('\nDone. Clean up with: delete from auth.users where id = \'' + auth.user?.id + "';");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
