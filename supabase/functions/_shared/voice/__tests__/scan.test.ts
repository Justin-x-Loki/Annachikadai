// Scan-fix: speech while the "Scan item" sheet is open (context.mode 'scan'). The two real
// transcripts from the first webcam test are the regression cases. Vision and Supabase are mocked.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import type { CatalogueItem } from '../../contracts/types.ts';
import { VoiceRequestSchema, VoiceResponseSchema, type VoiceRequest } from '../../contracts/voice.ts';
import { makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { clarifyText } from '../echo-text.ts';
import { runPipeline } from '../pipeline.ts';
import { repeatedNumber, SCAN_ALLOWED, scanIntents } from '../scan.ts';
import type { VisionRead } from '../vision.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID, type FetchMock } from './fake-backend.ts';

const TODAY = '2026-12-10';
const JPEG = '/9j/' + 'A'.repeat(400);
/** Synthetic, check-digit-valid codes. */
const PARLE55_GTIN = '8900000000036';
const PARLE800_GTIN = '8900000000043';
const SURF_GTIN = '8900000000012';

/** Heard in production with the scan sheet open, no barcode hit, no image used. */
const REAL_1 = 'Parle-G fifty fifty and surpa.';
const REAL_2 = 'Parle-G, Parle-G, ninety rupees, ten.';
const BILL_TYPES = ['add_items', 'switch_bill', 'close_bill', 'cancel_bill', 'mark_paid', 'remove_item', 'set_qty', 'pickup_order'];

const isVision = (body: FetchMock['llmBodies'][number]): boolean =>
  (body.tools as { function: { name: string } }[]).some((t) => t.function.name === 'report_product');

function catalogue(extra: CatalogueItem[] = []): CatalogueItem[] {
  const gt: Record<string, string> = { 'sp-parle55': PARLE55_GTIN, 'sp-parle800': PARLE800_GTIN, 'sp-surf500': SURF_GTIN };
  return [...makeCatalogue().map((c) => (gt[c.shop_product_id] ? { ...c, gtin: gt[c.shop_product_id] } : c)), ...extra];
}

interface RunOpts {
  image?: boolean;
  barcode?: string;
  scan?: boolean;
  vision?: VisionRead;
  catalogue?: CatalogueItem[];
  /** What the text LLM answers (counter mode only). */
  llm?: { name: string; args: unknown }[];
  extra?: Partial<VoiceRequest>;
}

async function run(text: string, opts: RunOpts = {}) {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: opts.catalogue ?? catalogue() });
  const fm = fetchMock({ llm: (body) => (isVision(body) ? [{ name: 'report_product', args: opts.vision ?? { name: '', brand: null, pack_size: null, unit: null, is_loose: false, mrp_paise: null, expiry: null, confidence: 0 } }] : (opts.llm ?? [])) });
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: TODAY, language_hint: 'en', ui_language: 'en',
    ...(opts.image ? { image_base64: JPEG, image_mime: 'image/jpeg' } : {}),
    ...(opts.barcode ? { barcode: opts.barcode } : {}),
    context: { open_bills: [1], active_bill: 1, ...(opts.scan === false ? {} : { mode: 'scan' }) },
    ...opts.extra,
  });
  const res = await runPipeline({
    client: fb.client, userId: USER_ID, request,
    env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['text-model'], visionModels: ['vision-a'], fetchImpl: fm.fetchImpl },
  });
  expect(VoiceResponseSchema.safeParse(res.response).success).toBe(true);
  const visionCalls = fm.llmBodies.filter(isVision).length;
  return { res: res.response, debug: res.debug, visionCalls, textLlmCalls: fm.llmCalls() - visionCalls };
}

const types = (intents: readonly Intent[]) => intents.map((i) => i.type);
const asks = (intents: readonly Intent[]) => intents.filter((i): i is Extract<Intent, { type: 'ask_clarification' }> => i.type === 'ask_clarification');
const noBill = (intents: readonly Intent[]) => expect(types(intents).filter((t) => BILL_TYPES.includes(t))).toEqual([]);
const ids = (i: Extract<Intent, { type: 'ask_clarification' }>) => i.options.map((o) => o.shop_product_id);

beforeEach(() => clearCatalogueCache());

describe('root cause (counter mode, before the fix had a scan context)', () => {
  // Was: the text LLM's add_items (50 Parle-G) landed on the bill. Reliability fix 1: a doubled
  // number is never a quantity at the counter either, so the model's 50 is not accepted: a question.
  it('REAL_1 without context.mode: the model\'s 50 x Parle-G never lands on the bill, the owner is asked', async () => {
    const { res } = await run(REAL_1, {
      scan: false,
      llm: [{ name: 'add_items', args: { items: [{ shop_product_id: 'sp-parle55', qty: 50, unit: 'pcs', spoken: 'Parle-G fifty fifty', confidence: 0.9 }] } }],
    });
    expect(types(res.intents)).not.toContain('add_items');
    expect(types(res.intents)).toContain('ask_clarification');
  });
});

describe('scan mode: real transcript 1 "Parle-G fifty fifty and surpa."', () => {
  it('no camera: never a bill line, never qty 50, no LLM; asks which Parle-G (no quantity) and about "surpa"', async () => {
    const { res, textLlmCalls, visionCalls } = await run(REAL_1);
    expect(textLlmCalls + visionCalls).toBe(0);
    noBill(res.intents);
    expect(types(res.intents)).not.toContain('receive_stock');
    const q = asks(res.intents);
    expect(q).toHaveLength(2);
    expect(ids(q[0]!)).toEqual(expect.arrayContaining(['sp-parle55', 'sp-parle800']));
    expect(q[0]!.qty).toBeUndefined();
    expect(q.every((a) => a.then === 'receive_stock')).toBe(true);
    expect(res.fast_path).toBe(true);
  });

  it('with an image: the product was named, so the photo is not read; same answer', async () => {
    const { res, visionCalls, textLlmCalls } = await run(REAL_1, { image: true });
    expect(visionCalls + textLlmCalls).toBe(0);
    noBill(res.intents);
    expect(types(res.intents)).toEqual(['ask_clarification', 'ask_clarification']);
  });

  it('with the Parle-G 55 g barcode: the pack is known, but "fifty fifty" is doubtful -> "How many came in?"', async () => {
    const { res, visionCalls, textLlmCalls } = await run(REAL_1, { barcode: PARLE55_GTIN, image: true });
    expect(visionCalls + textLlmCalls).toBe(0);
    noBill(res.intents);
    const q = asks(res.intents);
    expect(q[0]).toMatchObject({ question: clarifyText('en', 'scan_qty'), then: 'receive_stock', options: [{ shop_product_id: 'sp-parle55' }] });
    expect(q[0]!.qty).toBeUndefined();
    expect(res.timings.barcode_hit).toBe(true);
  });

  it('a "50-50" biscuit in the catalogue is offered as a chip for the doubled number', async () => {
    const fifty: CatalogueItem = { ...makeCatalogue()[0]!, shop_product_id: 'sp-5050', product_id: 'p-5050', name: 'Britannia 50-50 Biscuits 62 g', brand: 'Britannia', category: 'Biscuits', pack_size: 62, unit: 'g', is_loose: false, price_paise: 1000, stock: 10 };
    const { res } = await run(REAL_1, { catalogue: catalogue([fifty]) });
    noBill(res.intents);
    expect(ids(asks(res.intents)[0]!)).toContain('sp-5050');
  });
});

describe('scan mode: real transcript 2 "Parle-G, Parle-G, ninety rupees, ten."', () => {
  it('no camera: ONE Parle-G (not two lines), qty 10 carried on the "which pack?" chips; ₹90 fits only the 800 g (confirm)', async () => {
    const { res, textLlmCalls } = await run(REAL_2);
    expect(textLlmCalls).toBe(0);
    noBill(res.intents);
    const q = asks(res.intents);
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ then: 'receive_stock', qty: 10 });
    expect(ids(q[0]!)).toEqual(expect.arrayContaining(['sp-parle55', 'sp-parle800']));
    expect(res.intents).toContainEqual({ type: 'set_price', shop_product_id: 'sp-parle800', price_paise: 9000, needs_confirm: true });
  });

  it('with an image only: same (named product wins, no vision call)', async () => {
    const { res, visionCalls } = await run(REAL_2, { image: true });
    expect(visionCalls).toBe(0);
    noBill(res.intents);
    expect(asks(res.intents)).toHaveLength(1);
  });

  it('with the 800 g barcode: fast path, 10 received and the rate set, no LLM, no vision', async () => {
    const { res, visionCalls, textLlmCalls } = await run(REAL_2, { barcode: PARLE800_GTIN, image: true });
    expect(visionCalls + textLlmCalls).toBe(0);
    expect(res.intents).toEqual([
      { type: 'receive_stock', items: [{ shop_product_id: 'sp-parle800', qty: 10 }] },
      { type: 'set_price', shop_product_id: 'sp-parle800', price_paise: 9000 },
    ]);
    expect(res.timings.llm_ms).toBe(0);
    expect(res.timings.vision_ms).toBe(0);
  });

  it('with the 55 g barcode: ₹90 for a ₹5 pack moves the rate > 3x, so it asks first (existing rule)', async () => {
    const { res } = await run(REAL_2, { barcode: PARLE55_GTIN });
    expect(res.intents).toEqual([
      { type: 'receive_stock', items: [{ shop_product_id: 'sp-parle55', qty: 10 }] },
      { type: 'set_price', shop_product_id: 'sp-parle55', price_paise: 9000, needs_confirm: true },
    ]);
  });
});

describe('scan mode: other rules', () => {
  it('no product named + barcode: a bare number is enough (no "idha" needed)', async () => {
    const { res, visionCalls } = await run('fifty', { barcode: SURF_GTIN, image: true });
    expect(visionCalls).toBe(0);
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 50 }] }]);
  });

  it('no product named + barcode + only a rate: asks how many came in, and sets the rate of that item', async () => {
    const { res } = await run('ninety rupees', { barcode: SURF_GTIN });
    expect(asks(res.intents)[0]).toMatchObject({ question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: 'sp-surf500' }] });
    expect(res.intents).toContainEqual({ type: 'set_price', shop_product_id: 'sp-surf500', price_paise: 9000 });
  });

  it('a barcode hit with nothing said about quantity asks (it is not 1 in the scan sheet)', async () => {
    const { res } = await run('idha', { barcode: SURF_GTIN });
    expect(types(res.intents)).toEqual(['ask_clarification']);
    expect(asks(res.intents)[0]!.question).toBe(clarifyText('en', 'scan_qty'));
  });

  it('a photo-locked item with nothing said about quantity asks too; with a number it is written', async () => {
    const vision: VisionRead = { name: 'Surf Excel', brand: 'Surf Excel', pack_size: 500, unit: 'g', is_loose: false, mrp_paise: 12000, expiry: null, confidence: 0.9 };
    const none = await run('idha', { image: true, vision });
    expect(none.visionCalls).toBe(1);
    expect(asks(none.res.intents)[0]).toMatchObject({ question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: 'sp-surf500' }] });
    const ten = await run('pathu', { image: true, vision });
    expect(ten.res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 10 }] }]);
  });

  it('a product named while the barcode is another item of this shop: asks which, writes nothing', async () => {
    const { res } = await run('10 Surf Excel 500 g', { barcode: PARLE800_GTIN });
    expect(types(res.intents)).toEqual(['ask_clarification']);
    const q = asks(res.intents)[0]!;
    expect(q.question).toBe(clarifyText('en', 'scan_which'));
    expect(ids(q).slice(0, 2)).toEqual(['sp-parle800', 'sp-surf500']);
    expect(q.qty).toBe(10);
  });

  it('a quantity above the item cap asks for a confirm; the chip carries the number', async () => {
    const { res } = await run('300', { barcode: SURF_GTIN });
    expect(asks(res.intents)[0]).toMatchObject({ question: clarifyText('en', 'scan_big'), qty: 300, options: [{ shop_product_id: 'sp-surf500' }] });
  });

  it('a named, certain product with a number is received; expiry attaches to the receipt', async () => {
    const { res } = await run('Surf Excel 500 g 12, expiry naalaikku');
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 12, expiry: '2026-12-11' }] }]);
  });

  it('bill commands are never returned; alone they get a short "scanning stock" line in the UI language', async () => {
    for (const t of ['Bill 1 close', 'cash', 'Bill 2', '4821 pickup']) {
      const { res } = await run(t);
      expect(res.intents).toEqual([{ type: 'ask_clarification', question: clarifyText('en', 'scan_only'), options: [], spoken_phrase: t, then: 'receive_stock' }]);
    }
    const ta = await run('Bill 1 close', { extra: { ui_language: 'ta' } });
    expect(asks(ta.res.intents)[0]!.question).toBe(clarifyText('ta', 'scan_only'));
  });

  it('a stock question still works in the scan sheet', async () => {
    const { res } = await run('Surf Excel 500 g evlo irukku');
    expect(types(res.intents)).toEqual(['query_stock']);
  });
});

describe('scan helpers', () => {
  it('repeatedNumber', () => {
    expect(repeatedNumber('Parle-G fifty fifty')).toBe(50);
    expect(repeatedNumber('50-50 biscuit')).toBe(50);
    expect(repeatedNumber('Parle-G fifty')).toBeNull();
    expect(repeatedNumber('rendu kilo')).toBeNull();
    // Compound numbers are one number, never a doubt; the same compound twice is.
    expect(repeatedNumber('Milk Bikis twenty five')).toBeNull();
    expect(repeatedNumber('twenty five twenty five')).toBe(25);
    expect(repeatedNumber('twenty twenty five')).toBeNull();
  });

  it('scanIntents drops every bill intent and turns add_items chips into receipts', () => {
    const notes: string[] = [];
    const out = scanIntents(
      [
        { type: 'add_items', items: [{ shop_product_id: 'a', qty: 1, unit: 'pcs', spoken: 'a', confidence: 1 }] },
        { type: 'close_bill', bill_no: 1 },
        { type: 'mark_paid', mode: 'cash' },
        { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: 'a', then: 'add_items', bill_no: 1 },
        { type: 'receive_stock', items: [{ shop_product_id: 'a', qty: 2 }] },
      ],
      notes,
    );
    expect(out).toEqual([
      { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: 'a', then: 'receive_stock' },
      { type: 'receive_stock', items: [{ shop_product_id: 'a', qty: 2 }] },
    ]);
    expect(notes).toHaveLength(3);
    expect(SCAN_ALLOWED.has('add_items')).toBe(false);
  });
});
