// Scan to bill, item A + bug 1: "new item" in the scan sheet (stock target). The phone-test
// transcripts, with the text model mocked (fake fetch): success, failure, junk. Bug 1 runs on the
// scan fixture, which has the production alias "britannia" -> Britannia Good Day Cashew 75 g.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import { VoiceRequestSchema, VoiceResponseSchema } from '../../contracts/voice.ts';
import { echoBrandItems, scanAliases, scanCatalogue } from '../../lang/__fixtures__/scan-catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { checkRead, detectNewItem, heardNumbers, NEW_ITEM_TOOL, onlyFiller, parseNewItem } from '../new-item.ts';
import { runPipeline } from '../pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID, userMessage, type FetchMock } from './fake-backend.ts';

const TODAY = '2026-12-11';
const GTIN = '6291007901085';
const BUG1 = 'pudhu item Britannia 50-50, pathu packet, pathu rubai';
const T1 = 'Pudhu item Britannia fifty fifty, onnu pathu roopai, add ten.';
const T2 = 'Add this as a new item. Each is Britannia fifty fifty, each cost rupees ten, total fifty kaman.';
const T3 = 'Britannia fifty fifty, a new item.';
const T4 = "No, it's named Britannia fifty fifty, new item.";
const T5 = 'Add a new item for this barcode please.';

type Read = Record<string, unknown>;
const read = (r: Partial<Read>): Read => ({ name: '', brand: null, pack_size: null, unit: null, rate_rupees: null, mrp_rupees: null, qty: null, is_loose: false, expiry_phrase: null, ...r });

type LlmAnswer = (body: FetchMock['llmBodies'][number]) => { name: string; args: unknown }[] | Response;

async function run(text: string, opts: { llm?: LlmAnswer; barcode?: string | null; target?: 'stock' | 'bill' | null; scan?: boolean } = {}) {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: [...scanCatalogue(), ...echoBrandItems()], aliases: scanAliases() });
  const fm = fetchMock({ llm: opts.llm ?? (() => []) });
  const target = opts.target === undefined ? 'stock' : opts.target;
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: TODAY, language_hint: 'en', ui_language: 'en',
    ...(opts.barcode === null ? {} : { barcode: opts.barcode ?? GTIN }),
    context: { open_bills: [1], active_bill: 1, ...(opts.scan === false ? {} : { mode: 'scan', ...(target ? { scan_target: target } : {}) }) },
  });
  const res = await runPipeline({
    client: fb.client, userId: USER_ID, request,
    env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['text-model', 'fallback-model'], visionModels: ['vision-a'], fetchImpl: fm.fetchImpl },
  });
  expect(VoiceResponseSchema.safeParse(res.response).success).toBe(true);
  return { res: res.response, debug: res.debug, fm };
}

const adds = (intents: readonly Intent[]) => intents.filter((i): i is Extract<Intent, { type: 'add_product' }> => i.type === 'add_product');
const only = (intents: readonly Intent[]) => {
  expect(intents).toHaveLength(1);
  expect(intents[0]!.type).toBe('add_product');
  return intents[0] as Extract<Intent, { type: 'add_product' }>;
};
const fails: LlmAnswer = () => new Response(JSON.stringify({ error: { message: 'upstream down' } }), { status: 502 });
const answers = (r: Read): LlmAnswer => () => [{ name: 'report_new_item', args: r }];

beforeEach(() => clearCatalogueCache());

describe('bug 1: "new item" never becomes a receipt / rate of an existing item (alias "britannia" present)', () => {
  it('the live sentence, model down: add_product Britannia 50-50, ₹10, ×10, barcode, Good Day only offered', async () => {
    const { res } = await run(BUG1, { llm: fails });
    const a = only(res.intents);
    expect(a).toMatchObject({ name: 'Britannia 50-50', brand: 'Britannia', price_paise: 1000, qty: 10, needs_confirm: true, source: 'voice', gtin: GTIN });
    expect(a.alternatives?.map((x) => x.shop_product_id)).toContain('sp-goodday');
    expect(res.intents.some((i) => i.type === 'receive_stock' || i.type === 'set_price')).toBe(false);
  });

  it('the live sentence, model answers: the same card from the model', async () => {
    const { res, fm } = await run(BUG1, { llm: answers(read({ name: 'Britannia 50-50', brand: 'Britannia', rate_rupees: 10, qty: 10 })) });
    expect(only(res.intents)).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 10, gtin: GTIN });
    expect(fm.llmCalls()).toBe(1);
    expect(res.model).toBe('text-model');
    expect(res.fast_path).toBe(false);
  });

  it('the model naming an existing item is still a new-item card (never an id)', async () => {
    const { res } = await run(BUG1, { llm: answers(read({ name: 'Britannia Good Day Cashew', brand: 'Britannia', rate_rupees: 10, qty: 10, shop_product_id: 'sp-goodday' } as Read)) });
    // "Good Day Cashew" was never said: the model's reading is dropped, the deterministic one is used.
    expect(only(res.intents).name).toBe('Britannia 50-50');
  });

  // New-item reply fix (case 3): the counter now follows the same rule. Was: receive_stock Good Day
  // ×10 + set_price ₹10, no model call.
  it('counter mode: the same sentence is a new-item card too (never Good Day ×10 + ₹10)', async () => {
    const { res, fm } = await run(BUG1, { scan: false, barcode: null, llm: fails });
    expect(only(res.intents)).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 10, needs_confirm: true });
    expect(fm.llmCalls()).toBe(2);
  });
});

describe('A: the phone-test transcripts, model answers', () => {
  it('1: "Pudhu item Britannia fifty fifty, onnu pathu roopai, add ten."', async () => {
    const { res, fm } = await run(T1, { llm: answers(read({ name: 'Britannia 50-50', brand: 'Britannia', rate_rupees: 10, qty: 10 })) });
    expect(only(res.intents)).toMatchObject({ name: 'Britannia 50-50', brand: 'Britannia', price_paise: 1000, qty: 10, gtin: GTIN });
    // One forced call of the dedicated tool with the dedicated prompt, the transcript quoted.
    const body = fm.llmBodies[0]!;
    expect((body.tools as { function: { name: string } }[]).map((t) => t.function.name)).toEqual(['report_new_item']);
    expect(JSON.stringify(body)).toContain('"tool_choice":{"type":"function","function":{"name":"report_new_item"}}');
    expect(userMessage(body)).toContain('onnu pathu roopai');
    expect(res.timings.llm_ms).toBeGreaterThanOrEqual(0);
  });

  it('2: "Add this as a new item. Each is …, each cost rupees ten, total fifty kaman."', async () => {
    const { res } = await run(T2, { llm: answers(read({ name: 'Britannia 50-50', brand: 'Britannia', rate_rupees: 10, qty: 50 })) });
    expect(only(res.intents)).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 50 });
  });

  it('3: "Britannia fifty fifty, a new item." (new item at the end)', async () => {
    const { res } = await run(T3, { llm: answers(read({ name: 'Britannia 50-50', brand: 'Britannia' })) });
    const a = only(res.intents);
    expect(a).toMatchObject({ name: 'Britannia 50-50', price_paise: null });
    expect(a.qty).toBeUndefined();
  });

  it('4: "No, it\'s named Britannia fifty fifty, new item."', async () => {
    const { res } = await run(T4, { llm: answers(read({ name: 'Britannia 50-50', brand: 'Britannia' })) });
    expect(only(res.intents).name).toBe('Britannia 50-50');
  });

  it('5: "Add a new item for this barcode please." -> empty card with the barcode, no model call', async () => {
    const { res, fm, debug } = await run(T5);
    expect(only(res.intents)).toMatchObject({ name: '', gtin: GTIN, needs_confirm: true });
    expect(fm.llmCalls()).toBe(0);
    expect(res.timings.llm_ms).toBe(0);
    expect(debug.scan?.new_item).toBe('empty');
    expect(res.echo_text).toBe('New item: say or type its name.');
  });

  it('5, older app (no scan_target): asks for the name as before, keeps the barcode', async () => {
    const { res } = await run(T5, { target: null });
    expect(res.intents).toHaveLength(1);
    expect(res.intents[0]).toMatchObject({ type: 'ask_clarification', options: [], gtin: GTIN });
  });

  it('a variant name with a pack size, MRP and expiry', async () => {
    const { res } = await run('pudhu item Britannia fifty fifty maska chaska, 120 gram, MRP 30, 25 rupees, 12 packet, expiry March 2027', {
      llm: answers(read({ name: 'Britannia 50-50 Maska Chaska', brand: 'Britannia', pack_size: 120, unit: 'g', rate_rupees: 25, mrp_rupees: 30, qty: 12, expiry_phrase: 'March 2027' })),
    });
    expect(only(res.intents)).toMatchObject({ name: 'Britannia 50-50 Maska Chaska', pack_size: 120, unit: 'g', price_paise: 2500, mrp_paise: 3000, qty: 12, expiry: '2027-03-31' });
  });
});

describe('A: model failure / junk falls back to the deterministic reading', () => {
  it('1 with the model down', async () => {
    const { res, debug } = await run(T1, { llm: fails });
    expect(only(res.intents)).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 10 });
    expect(res.model).toBeNull();
    expect(debug.scan?.new_item).toBe('fallback');
    expect(debug.notes.join(' ')).toMatch(/model failed .*text-model.*fallback-model/);
  });

  it('2 with the model down', async () => {
    const { res } = await run(T2, { llm: fails });
    expect(only(res.intents)).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 50 });
  });

  it('3 and 4 with the model down', async () => {
    for (const t of [T3, T4]) expect(only((await run(t, { llm: fails })).res.intents).name).toBe('Britannia 50-50');
  });

  it('a name that was never said -> the deterministic reading', async () => {
    const { res } = await run(T1, { llm: answers(read({ name: 'Sunfeast Dark Fantasy', rate_rupees: 10, qty: 10 })) });
    expect(only(res.intents).name).toBe('Britannia 50-50');
  });

  it('numbers that were never said are dropped, not guessed', async () => {
    const { res } = await run(T3, { llm: answers(read({ name: 'Britannia 50-50', rate_rupees: 12, qty: 24, pack_size: 75, unit: 'g' })) });
    const a = only(res.intents);
    expect(a.price_paise).toBeNull();
    expect(a.qty).toBeUndefined();
    expect(a.pack_size).toBeUndefined();
  });

  it('a gtin from the model is never used (only the request barcode is attached)', async () => {
    const { res } = await run(T3, { barcode: null, llm: answers(read({ name: 'Britannia 50-50', gtin: '8901063010017' } as Read)) });
    expect(adds(res.intents)[0]?.gtin).toBeUndefined();
  });
});

describe('new-item pieces', () => {
  it('detects a new item anywhere, and not "new stock"', () => {
    for (const t of [T1, T2, T3, T4, T5, 'idhu pudhusu, Tiger biscuit', 'naya saman Parle Monaco', 'new product Hide and Seek', 'ye puthu porul']) expect(detectNewItem(t), t).not.toBeNull();
    for (const t of ['Milk Bikis new stock', 'pathu Tata salt', 'naya maal aaya', 'Britannia fifty fifty']) expect(detectNewItem(t), t).toBeNull();
    expect(detectNewItem('pudhu item A, pathu. pudhu item B, anju')?.count).toBe(2);
  });

  it('only filler after the phrase', () => {
    expect(onlyFiller(detectNewItem(T5)!.rest)).toBe(true);
    expect(onlyFiller(detectNewItem('pudhu item idha')!.rest)).toBe(true);
    expect(onlyFiller(detectNewItem(T3)!.rest)).toBe(false);
  });

  it('deterministic reading: doubled number after a name word is the name, rate words, quantity words, no currency in the name', () => {
    expect(parseNewItem(detectNewItem(T1)!.rest, TODAY)).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 10 });
    expect(parseNewItem(detectNewItem(T2)!.rest, TODAY)).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 50 });
    expect(parseNewItem('Tiger biscuit, ₹5, 20 packet', TODAY)).toMatchObject({ name: 'Tiger biscuit', price_paise: 500, qty: 20 });
    expect(parseNewItem('Good Knight, ek ka das rupaye, bees', TODAY)).toMatchObject({ name: 'Good Knight', price_paise: 1000, qty: 20 });
    expect(parseNewItem('Britannia roopai', TODAY).name).toBe('Britannia');
  });

  it('checkRead: ranges, units, rupees -> paise, expiry via dates.ts', () => {
    const t = 'Tiger biscuit, 5000 packet, zero rupees, box, expiry next month';
    const r = checkRead(read({ name: 'Tiger biscuit', qty: 5000, rate_rupees: 0, pack_size: 1, unit: 'box', expiry_phrase: 'next month' }), t, TODAY)!;
    expect(r).toMatchObject({ name: 'Tiger biscuit', qty: null, price_paise: null, pack_size: null, unit: null, expiry: '2027-01-11' });
    expect(checkRead({ name: 5 }, t, TODAY)).toBeNull();
    expect(checkRead(read({ name: 'rupees Tiger new item' }), 'Tiger', TODAY)?.name).toBe('Tiger');
    expect(heardNumbers('Britannia 50-50, onnu pathu roopai, twenty five')).toEqual(new Set([50, 1, 10, 20, 25, 5]));
  });

  it('the tool never asks for an id or a barcode', () => {
    expect(Object.keys((NEW_ITEM_TOOL.function.parameters as { properties: object }).properties)).not.toEqual(expect.arrayContaining(['gtin']));
    expect(Object.keys((NEW_ITEM_TOOL.function.parameters as { properties: object }).properties)).not.toEqual(expect.arrayContaining(['shop_product_id']));
  });
});
