// Scan UX (webcam test): a brand-new product named by VOICE while a barcode is on screen kept no
// barcode, because only image-sourced add_product got the request's gtin. Now, in scan mode, a
// barcode that no item of THIS shop has is attached to the one voice-named new item (server-set
// from the request, never from the model). Vision, STT and Supabase are mocked.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import type { CatalogueItem } from '../../contracts/types.ts';
import { VoiceRequestSchema, VoiceResponseSchema } from '../../contracts/voice.ts';
import { makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { runPipeline } from '../pipeline.ts';
import { validateCalls } from '../validate.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from './fake-backend.ts';
import { segmentsFor } from './helpers.ts';

/** The real pack's code from the webcam test (check digit valid). */
const NEW_GTIN = '6291007901085';
const SURF_GTIN = '8900000000012';
const SAID = 'pudhu item Britannia 50-50, pathu packet, pathu rubai';

function catalogue(extra: Partial<Record<string, string>> = {}): CatalogueItem[] {
  const gt: Record<string, string | undefined> = { 'sp-surf500': SURF_GTIN, ...extra };
  return makeCatalogue().map((c) => (gt[c.shop_product_id] ? { ...c, gtin: gt[c.shop_product_id] } : c));
}

interface RunOpts {
  barcode?: string;
  scan?: boolean;
  catalogue?: CatalogueItem[];
  foreign?: CatalogueItem[];
  keepCache?: boolean;
}

async function run(text: string, opts: RunOpts = {}) {
  if (!opts.keepCache) clearCatalogueCache();
  const fb = fakeClient({ catalogue: opts.catalogue ?? catalogue(), ...(opts.foreign ? { foreign: opts.foreign } : {}) });
  const fm = fetchMock({ llm: () => [] });
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: '2026-12-10', language_hint: 'en', ui_language: 'en',
    ...(opts.barcode ? { barcode: opts.barcode } : {}),
    context: { open_bills: [1], active_bill: 1, ...(opts.scan === false ? {} : { mode: 'scan' }) },
  });
  const res = await runPipeline({
    client: fb.client, userId: USER_ID, request,
    env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['text-model'], visionModels: ['vision-a'], fetchImpl: fm.fetchImpl },
  });
  expect(VoiceResponseSchema.safeParse(res.response).success).toBe(true);
  return { res: res.response, debug: res.debug, reads: fb.reads, llmCalls: fm.llmCalls() };
}

const addProducts = (intents: readonly Intent[]) => intents.filter((i): i is Extract<Intent, { type: 'add_product' }> => i.type === 'add_product');

beforeEach(() => clearCatalogueCache());

describe('a voice-named new item takes the unknown barcode in view (scan mode)', () => {
  it('the webcam-test sentence: add_product carries the request barcode, no vision', async () => {
    const { res, debug, llmCalls } = await run(SAID, { barcode: NEW_GTIN });
    const adds = addProducts(res.intents);
    expect(adds.length).toBeGreaterThan(0);
    expect(adds[0]).toMatchObject({ name: 'Britannia 50-50', qty: 10, price_paise: 1000, source: 'voice', gtin: NEW_GTIN, needs_confirm: true });
    // Scan to bill (item A): a new-item sentence now asks the text model to fill the card (one
    // report_new_item call; this mock answers nothing, so the deterministic reading is used). Was 0.
    expect(llmCalls).toBe(1);
    expect(debug.barcode).toMatchObject({ status: 'unknown', gtin: NEW_GTIN, new_item: true });
  });

  it('a UPC-A read (12 digits) is attached in its canonical 13-digit form', async () => {
    const { res } = await run('pudhu item Hide and Seek, pathu, 30 rupees', { barcode: '036000291452' });
    expect(addProducts(res.intents)[0]?.gtin).toBe('0036000291452');
  });

  it('a barcode of another SHOP only (not linked here) is still attached: create_product reuses that product', async () => {
    const foreign = [{ ...makeCatalogue()[0]!, shop_product_id: 'their-item', gtin: NEW_GTIN }];
    const { res } = await run(SAID, { barcode: NEW_GTIN, foreign });
    expect(addProducts(res.intents)[0]?.gtin).toBe(NEW_GTIN);
  });
});

describe('when the barcode is NOT attached', () => {
  it('the barcode already belongs to an item of this shop (cached catalogue)', async () => {
    const { res, debug } = await run(SAID, { barcode: SURF_GTIN });
    expect(addProducts(res.intents)[0]?.gtin).toBeUndefined();
    expect(debug.notes.join(' ')).toMatch(/belongs to sp-surf500/);
  });

  it('the barcode was linked after the catalogue was cached (found by the fresh shop-filtered read)', async () => {
    await run('Surf evlo irukku', { catalogue: makeCatalogue() }); // warm cache: no barcodes yet
    const { res, reads } = await run(SAID, { barcode: NEW_GTIN, keepCache: true, catalogue: catalogue({ 'sp-maggi': NEW_GTIN }) });
    expect(reads).toContain(`gtin:${NEW_GTIN}`);
    expect(addProducts(res.intents)[0]?.gtin).toBeUndefined();
  });

  it('no barcode in view', async () => {
    const { res } = await run(SAID);
    expect(addProducts(res.intents)[0]?.gtin).toBeUndefined();
  });

  it('an invalid barcode (check digit) is ignored', async () => {
    const { res, debug } = await run(SAID, { barcode: '6291007901086' });
    expect(addProducts(res.intents)[0]?.gtin).toBeUndefined();
    expect(debug.barcode).toMatchObject({ status: 'invalid' });
  });

  it('counter mode (no scan context): unchanged, never attached', async () => {
    const { res } = await run(SAID, { barcode: NEW_GTIN, scan: false });
    for (const a of addProducts(res.intents)) expect(a.gtin).toBeUndefined();
  });

  it('two new items named in one sentence: ambiguous, attached to neither', async () => {
    const { res, debug } = await run('pudhu item Hide and Seek, pathu, 30 rupees. pudhu item Bourbon, anju, 20 rupees', { barcode: NEW_GTIN });
    const adds = addProducts(res.intents);
    expect(adds.length).toBeGreaterThanOrEqual(2);
    for (const a of adds) expect(a.gtin).toBeUndefined();
    expect(debug.notes.join(' ')).toMatch(/2 items named, not attached/);
  });

  it('two items received in one sentence: attached to neither', async () => {
    const { res } = await run('pathu Tata salt, anju Maggi', { barcode: NEW_GTIN });
    const items = res.intents.flatMap((i) => (i.type === 'receive_stock' ? i.items : []));
    expect(items.length).toBe(2);
    for (const it of items) expect(it.gtin).toBeUndefined();
  });

  it('a named item that already has another barcode is never offered this one', async () => {
    const { res } = await run('pathu Surf Excel 500 g', { barcode: NEW_GTIN });
    const items = res.intents.flatMap((i) => (i.type === 'receive_stock' ? i.items : []));
    expect(items.map((x) => x.shop_product_id)).toEqual(['sp-surf500']);
    expect(items[0]!.gtin).toBeUndefined();
  });
});

describe('"say the item name to link it": an existing item named with an unknown barcode in view', () => {
  it('a receipt of one named item carries the barcode (the app then offers "Save barcode for …")', async () => {
    const { res, llmCalls } = await run('pathu Tata salt', { barcode: NEW_GTIN });
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-salt', qty: 10, gtin: NEW_GTIN }] }]);
    expect(llmCalls).toBe(0);
  });

  it('the item named without a number: the "How many came in?" question carries it', async () => {
    const { res } = await run('Tata salt', { barcode: NEW_GTIN });
    const asks = res.intents.filter((i) => i.type === 'ask_clarification');
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ then: 'receive_stock', gtin: NEW_GTIN });
  });

  it('the barcode of a shop item never goes onto another named item (existing conflict handling)', async () => {
    const { res } = await run('pathu Tata salt', { barcode: SURF_GTIN });
    for (const i of res.intents) if (i.type === 'receive_stock') for (const it of i.items) expect(it.gtin).toBeUndefined();
  });
});

describe('the model can still never supply a gtin', () => {
  it('validate strips a gtin from an LLM add_product (existing rule, unchanged)', () => {
    const out = validateCalls({
      mode: 'owner',
      calls: [{ name: 'add_product', args: { name: 'Hide and Seek', price_paise: 3000, qty: 10, gtin: NEW_GTIN }, parsed: true }],
      segments: segmentsFor('pudhu item Hide and Seek, pathu, 30 rupees'),
      context: { open_bills: [] },
    });
    const adds = out.intents.map((p) => p.intent).filter((i) => i.type === 'add_product');
    expect(adds.length).toBeGreaterThan(0);
    for (const a of adds) expect((a as { gtin?: string }).gtin).toBeUndefined();
  });
});
