// Voice new item by question and answer: the open card asked for a field (context.new_item.ask) and
// the next sentence fills it, never a bill line or a receipt. 'new item' with no name at the counter
// opens an empty card for an app that says it can (context.new_item.card).
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import { VoiceRequestSchema, VoiceResponseSchema } from '../../contracts/voice.ts';
import { scanAliases, scanCatalogue } from '../../lang/__fixtures__/scan-catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { runPipeline } from '../pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from './fake-backend.ts';

const fails = () => new Response(JSON.stringify({ error: { message: 'upstream down' } }), { status: 502 });

async function run(text: string, newItem?: { card?: true; ask?: 'name' | 'qty' | 'price' }, opts: { scan?: boolean } = {}) {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: scanCatalogue(), aliases: scanAliases() });
  const fm = fetchMock({ llm: fails });
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: '2026-12-12', language_hint: 'en', ui_language: 'en',
    context: { open_bills: [1], active_bill: 1, ...(newItem ? { new_item: newItem } : {}), ...(opts.scan ? { mode: 'scan', scan_target: 'stock' } : {}) },
  });
  const r = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['text-model'], fetchImpl: fm.fetchImpl } });
  expect(VoiceResponseSchema.safeParse(r.response).success).toBe(true);
  return r.response;
}

const card = (intents: readonly Intent[]) => {
  expect(intents).toHaveLength(1);
  expect(intents[0]!.type).toBe('add_product');
  return intents[0] as Extract<Intent, { type: 'add_product' }>;
};

beforeEach(() => clearCatalogueCache());

describe('counter: "new item" with nothing else', () => {
  it('an app that can open an empty card gets one', async () => {
    expect(card((await run('add new item', { card: true })).intents)).toMatchObject({ name: '' });
    expect(card((await run('add stock new item', { card: true })).intents)).toMatchObject({ name: '' });
  });
  it('an older app is still asked for the name', async () => {
    expect((await run('add new item')).intents[0]!.type).toBe('ask_clarification');
  });
});

describe('answers to the card question', () => {
  it('qty: a number, with or without a pack word', async () => {
    expect(card((await run('twenty', { card: true, ask: 'qty' })).intents)).toMatchObject({ name: '', qty: 20, price_paise: null });
    expect(card((await run('irupathu packet', { card: true, ask: 'qty' })).intents)).toMatchObject({ name: '', qty: 20 });
  });
  it('price: a bare number is the rate; rupees too', async () => {
    expect(card((await run('ten', { card: true, ask: 'price' })).intents)).toMatchObject({ name: '', price_paise: 1000 });
    expect(card((await run('pathu rubai', { card: true, ask: 'price' })).intents)).toMatchObject({ name: '', price_paise: 1000 });
    expect(card((await run('15 rupees', { card: true, ask: 'price' })).intents)).toMatchObject({ name: '', price_paise: 1500 });
  });
  it('qty question answered with qty and rate fills both', async () => {
    expect(card((await run('20 packet, 10 rupees', { card: true, ask: 'qty' })).intents)).toMatchObject({ qty: 20, price_paise: 1000 });
  });
  it('a number that names an item in the shop is still the answer, never a bill line', async () => {
    const r = await run('two', { card: true, ask: 'qty' });
    expect(card(r.intents)).toMatchObject({ qty: 2 });
  });
  it('name: the name (and anything else said) fills the card, aliases are only alternatives', async () => {
    const a = card((await run('Tiger biscuit, 20 packet, 10 rupees', { card: true, ask: 'name' })).intents);
    expect(a).toMatchObject({ name: 'Tiger biscuit', qty: 20, price_paise: 1000 });
  });
  it('no number for a qty / price question: read as usual', async () => {
    const r = await run('Bill 1 close', { card: true, ask: 'qty' });
    expect(r.intents.some((i) => i.type === 'add_product')).toBe(false);
  });
  it('"new item" again starts a new card', async () => {
    expect(card((await run('new item Tiger biscuit', { card: true, ask: 'price' })).intents)).toMatchObject({ name: 'Tiger biscuit' });
  });
  it('the scan sheet card is answered the same way', async () => {
    expect(card((await run('twenty five', { card: true, ask: 'qty' }, { scan: true })).intents)).toMatchObject({ qty: 25 });
  });
});
