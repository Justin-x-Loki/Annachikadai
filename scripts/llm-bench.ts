// Wave 0 spike (b): OpenRouter tool-calling check through the deployed `voice` function.
// 10 fixture utterances × model configs → p50 latency, valid tool-call rate, correctness.
// Usage: npx tsx scripts/llm-bench.ts [--runs 1]
import 'dotenv/config';

import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.EXPO_PUBLIC_SUPABASE_URL!, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false },
});

// What the matcher would hand the LLM: shop items with known aliases.
const CATALOGUE = [
  { id: 'sp-sugar', name: 'Sugar (loose)', unit: 'kg', price: 4800, aliases: ['sakkarai', 'cheeni', 'chini'] },
  { id: 'sp-fortune-1l', name: 'Fortune Sunflower Oil 1 L', unit: 'pcs', pack: '1 l', price: 16500, aliases: ['fortune wala tel', 'fortune oil'] },
  { id: 'sp-fortune-5l', name: 'Fortune Sunflower Oil 5 L', unit: 'pcs', pack: '5 l', price: 79000 },
  { id: 'sp-goldwinner-1l', name: 'Gold Winner Sunflower Oil 1 L', unit: 'pcs', pack: '1 l', price: 15800 },
  { id: 'sp-surf-500g', name: 'Surf Excel Easy Wash 500 g', unit: 'pcs', pack: '500 g', price: 7000, aliases: ['chhota surf'] },
  { id: 'sp-surf-1kg', name: 'Surf Excel Easy Wash 1 kg', unit: 'pcs', pack: '1 kg', price: 13500 },
  { id: 'sp-rin-bar', name: 'Rin Detergent Bar 250 g', unit: 'pcs', pack: '250 g', price: 2000, aliases: ['neela rin'] },
  { id: 'sp-parleg', name: 'Parle-G Biscuits 80 g', unit: 'pcs', pack: '80 g', price: 1000, aliases: ['laal parle'] },
  { id: 'sp-monaco', name: 'Parle Monaco 75 g', unit: 'pcs', pack: '75 g', price: 1000 },
  { id: 'sp-maggi', name: 'Maggi 2-Minute Noodles 70 g', unit: 'pcs', pack: '70 g', price: 1400 },
  { id: 'sp-amul-milk', name: 'Amul Taaza Milk 500 ml', unit: 'pcs', pack: '500 ml', price: 2900, aliases: ['amul doodh', 'amul paal'] },
  { id: 'sp-toor-dal', name: 'Toor Dal (loose)', unit: 'kg', price: 16000, aliases: ['thuvaram paruppu', 'arhar dal'] },
  { id: 'sp-ponni-rice', name: 'Ponni Rice (loose)', unit: 'kg', price: 6200, aliases: ['arisi', 'chawal'] },
  { id: 'sp-tata-salt', name: 'Tata Salt 1 kg', unit: 'pcs', pack: '1 kg', price: 2800, aliases: ['uppu', 'namak'] },
];

type Case = { text: string; mode: 'owner' | 'customer'; active: number | null; expect: string[] };
// Normalised expectations: sw:N | close:N | add:<id>:<qty> | q:<id>
const CASES: Case[] = [
  { text: 'Bill 1, rendu kilo sakkarai, Fortune wala tel one litre', mode: 'owner', active: null, expect: ['sw:1', 'add:sp-sugar:2', 'add:sp-fortune-1l:1'] },
  { text: 'Bill 2, chhota Surf', mode: 'owner', active: 1, expect: ['sw:2', 'add:sp-surf-500g:1'] },
  { text: 'Bill 1 close', mode: 'owner', active: 2, expect: ['close:1'] },
  { text: 'laal Parle chaar', mode: 'owner', active: 1, expect: ['add:sp-parleg:4'] },
  { text: 'do kilo cheeni', mode: 'owner', active: 1, expect: ['add:sp-sugar:2'] },
  { text: 'aadha kilo toor dal', mode: 'owner', active: 1, expect: ['add:sp-toor-dal:0.5'] },
  { text: 'teen Maggi aur ek Amul doodh', mode: 'owner', active: 1, expect: ['add:sp-maggi:3', 'add:sp-amul-milk:1'] },
  { text: 'Fortune oil irukka? How much?', mode: 'customer', active: null, expect: ['q:sp-fortune-1l'] },
  { text: 'Bill 3, naalu Parle-G, rendu Surf ek kilo', mode: 'owner', active: 1, expect: ['sw:3', 'add:sp-parleg:4', 'add:sp-surf-1kg:2'] },
  // As Sarvam actually transcribed our synthetic audio:
  { text: 'randu kilo sakare, Cota Surf', mode: 'owner', active: 2, expect: ['add:sp-sugar:2', 'add:sp-surf-500g:1'] },
];

const CONFIGS = [
  { label: 'haiku-5.5 / reasoning none', model: 'anthropic/claude-haiku-5.5', reasoning_effort: 'none' },
  { label: 'haiku-5.5 / reasoning low', model: 'anthropic/claude-haiku-5.5', reasoning_effort: 'low' },
  { label: 'gemini-3.8-flash / reasoning low', model: 'google/gemini-3.8-flash', reasoning_effort: 'low' },
];

type ToolCall = { name: string; arguments: string };
type LlmResult = { status: number; ms: number; model_used: string | null; tool_calls: ToolCall[]; content: string | null; error: unknown };

function normalise(calls: ToolCall[], active: number | null): string[] | null {
  const out: string[] = [];
  let current = active;
  try {
    for (const c of calls) {
      const a = JSON.parse(c.arguments || '{}');
      if (c.name === 'switch_bill') {
        current = a.bill_no;
        out.push(`sw:${a.bill_no}`);
      } else if (c.name === 'close_bill') out.push(`close:${a.bill_no ?? current}`);
      else if (c.name === 'add_items') for (const i of a.items) out.push(`add:${i.shop_product_id}:${Number(i.qty)}`);
      else if (c.name === 'query_stock') for (const id of a.shop_product_ids) out.push(`q:${id}`);
      else out.push(`${c.name}`);
    }
  } catch {
    return null; // unparseable arguments = invalid tool call
  }
  return out;
}

const sameMultiset = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
const pct = (xs: number[], p: number) => [...xs].sort((x, y) => x - y)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

async function main() {
  const runs = Number(process.argv[process.argv.indexOf('--runs') + 1]) || 1;
  const { data: auth, error } = await supabase.auth.signInAnonymously();
  if (error) throw error;

  // Warm the function so cold start doesn't land on the first model.
  await supabase.functions.invoke('voice', { body: { spike: 'health' } });

  const summary: string[] = [];
  for (const cfg of CONFIGS) {
    const lat: number[] = [];
    let valid = 0;
    let correct = 0;
    let n = 0;
    console.log(`\n=== ${cfg.label}`);
    for (let r = 0; r < runs; r++) {
      for (const c of CASES) {
        n++;
        const { data, error: e } = await supabase.functions.invoke('voice', {
          body: { spike: 'llm', model: cfg.model, reasoning_effort: cfg.reasoning_effort, text: c.text, mode: c.mode, active_bill: c.active, candidates: CATALOGUE },
        });
        const res = data as LlmResult;
        if (e || res.status !== 200) {
          console.log(`  ERR ${c.text} → ${e?.message ?? JSON.stringify(res.error).slice(0, 200)}`);
          continue;
        }
        lat.push(res.ms);
        const got = normalise(res.tool_calls, c.active);
        if (got && res.tool_calls.length > 0) valid++;
        const ok = got !== null && sameMultiset(got, c.expect);
        if (ok) correct++;
        console.log(`  ${ok ? 'OK ' : 'BAD'} ${String(res.ms).padStart(5)}ms  ${c.text}${ok ? '' : `\n        got ${JSON.stringify(got)} ${res.content ? `text="${res.content.slice(0, 80)}"` : ''}\n        exp ${JSON.stringify(c.expect)}`}`);
      }
    }
    const line = `${cfg.label.padEnd(34)} p50=${pct(lat, 0.5)}ms p90=${pct(lat, 0.9)}ms  valid=${valid}/${n}  correct=${correct}/${n}`;
    summary.push(line);
  }
  console.log('\n=== SUMMARY (latency = OpenRouter call measured inside the Edge Function)');
  summary.forEach((l) => console.log(l));
  await supabase.auth.signOut();
  console.log(`\nanon user to clean up: ${auth.user?.id}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
