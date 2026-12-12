// Scan to bill touched shared language code (segment.ts scan filler, owner-phrases.ts exports,
// contracts). The counter must be completely unaffected: every utterance below, at the counter
// (no context.mode), on two catalogues, with and without a barcode, must give byte-identical intents
// and echo to the deployed commit 72f7370. The baseline JSON was produced by this same loop run on
// a checkout of 72f7370 (the text model mocked to answer nothing).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import { VoiceRequestSchema } from '../../contracts/voice.ts';
import { makeAliases, makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { echoBrandItems, scanAliases, scanCatalogue } from '../../lang/__fixtures__/scan-catalogue.ts';
import { COUNTER_UTTERANCES } from '../__fixtures__/counter-utterances.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { detectNewItem } from '../new-item.ts';
import { runPipeline } from '../pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from './fake-backend.ts';

const BASELINE = JSON.parse(readFileSync(fileURLToPath(new URL('../__fixtures__/counter-baseline-72f7370.json', import.meta.url)), 'utf8')) as Record<string, unknown>;

it('counter utterances: byte-identical intents and echo to 72f7370', async () => {
  const out: Record<string, unknown> = {};
  for (const [name, cat, al] of [['main', makeCatalogue(), makeAliases()], ['scan', [...scanCatalogue(), ...echoBrandItems()], scanAliases()]] as const) {
    for (const text of COUNTER_UTTERANCES) {
      for (const barcode of [undefined, '6291007901085']) {
        clearCatalogueCache();
        const fb = fakeClient({ catalogue: [...cat], aliases: [...al] });
        const fm = fetchMock({ llm: () => [] });
        const request = VoiceRequestSchema.parse({ text, mode: 'owner', shop_id: SHOP_ID, today: '2026-12-11', language_hint: 'en', ui_language: 'en', ...(barcode ? { barcode } : {}), context: { open_bills: [1, 2], active_bill: 1 } });
        const res = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
        out[`${name}|${barcode ?? '-'}|${text}`] = { intents: res.response.intents, echo: res.response.echo_text, llm: fm.llmCalls() };
      }
    }
  }
  // New-item reply fix (case 3): an utterance that says "new item" (strict counter phrases) is now a
  // new-item card at the counter. Only those expectations changed; every other utterance is still
  // byte-identical to the 72f7370 baseline (the baseline file itself is untouched).
  // Reliability fixes (finale): the utterances in RELIABILITY_CHANGED changed on purpose (fixes 1, 2,
  // 4); they are checked one by one below. Every other utterance is still byte-identical.
  const textOf = (key: string): string => key.split('|').slice(2).join('|');
  const isNew = (key: string): boolean => detectNewItem(textOf(key), { strict: true }) !== null || textOf(key) in RELIABILITY_CHANGED;
  const keep = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !isNew(k)));
  expect(JSON.stringify(keep(out), null, 1)).toBe(JSON.stringify(keep(BASELINE), null, 1));
  const changed = COUNTER_UTTERANCES.filter((t) => detectNewItem(t, { strict: true }) !== null);
  expect(changed).toEqual(NEW_ITEM_UTTERANCES);
  for (const [k, v] of Object.entries(out)) {
    const check = RELIABILITY_CHANGED[textOf(k)];
    if (check) {
      check((v as { intents: Intent[] }).intents, k);
      continue;
    }
    if (!isNew(k)) continue;
    const { intents } = v as { intents: Intent[] };
    expect(intents, k).toHaveLength(1);
    const i = intents[0]!;
    if (k.endsWith('Add a new item for this barcode please.')) {
      // No name: the counter asks for it (as an older scan app is asked), never a receipt.
      expect(i, k).toMatchObject({ type: 'ask_clarification', question: 'Which item is it? Please say the item name.', options: [] });
      continue;
    }
    expect(i, k).toMatchObject({ type: 'add_product', needs_confirm: true, source: 'voice' });
    expect((i as { gtin?: string }).gtin, k).toBeUndefined();
  }
});

/** The snapshot utterances whose counter expectation changed (they say "new item"). */
const NEW_ITEM_UTTERANCES = [
  'pudhu item Britannia 50-50, pathu packet, pathu rubai',
  'Pudhu item Britannia fifty fifty, onnu pathu roopai, add ten.',
  'Add this as a new item. Each is Britannia fifty fifty, each cost rupees ten, total fifty kaman.',
  'Britannia fifty fifty, a new item.',
  "No, it's named Britannia fifty fifty, new item.",
  'Add a new item for this barcode please.',
  'naya saman Tiger biscuit, anju rubai, irupadhu packet',
];

const types = (intents: readonly Intent[]) => intents.map((i) => i.type);
const ask = (intents: readonly Intent[]) => intents.find((i): i is Extract<Intent, { type: 'ask_clarification' }> => i.type === 'ask_clarification');

/** Reliability fixes: counter utterances whose result changed on purpose, each with its new check.
 *  Before -> after (and why) is listed in /home/claude/repo/handoff-reliability.md. */
const RELIABILITY_CHANGED: Record<string, (intents: Intent[], key: string) => void> = {
  // Live fix 1: no Surf on the (empty) bill: one line saying so, without the model (was: "Which one
  // did you mean?" with Surf chips that would ADD it).
  'no, Surf hatao': (intents, k) => {
    expect(types(intents), k).toEqual(['ask_clarification']);
    expect(ask(intents), k).toMatchObject({ question: 'Bill 1 is empty. Nothing to remove.', options: [] });
  },
  // Fix 1: a doubled number is never a quantity. Main catalogue: same question, the text model is no
  // longer asked (llm 1 -> 0). Scan catalogue: was add_items 50 x Good Day (the production bug).
  'Britannia fifty fifty': (intents, k) => {
    expect(types(intents), k).toEqual(['ask_clarification']);
    expect(ask(intents)!.question, k).toBe('Which one did you mean?');
    expect(ask(intents)!.qty, k).toBeUndefined();
  },
  // Fix 2 (+ "this" at the counter): "bill one" / "bill onnukku" name the bill, so the chip adds the
  // number heard to that bill (was: a stock receipt chip, and "onnukku" asked as an unknown item).
  'add ten of these to bill one': (intents, k) => {
    expect(types(intents), k).toEqual(['ask_clarification', 'switch_bill']);
    expect(ask(intents), k).toMatchObject({ question: 'Which item is it? Please say the item name.', then: 'add_items', qty: 10 });
  },
  'idhu pathu bill onnukku add pannikko': (intents, k) => {
    expect(types(intents), k).toEqual(['ask_clarification', 'switch_bill']);
    expect(intents[1], k).toEqual({ type: 'switch_bill', bill_no: 1 });
    expect(ask(intents), k).toMatchObject({ question: 'Which item is it? Please say the item name.', then: 'add_items', qty: 10 });
  },
};
