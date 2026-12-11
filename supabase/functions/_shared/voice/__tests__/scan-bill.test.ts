// Scan to bill (item B): the scan sheet opened from the counter (context.mode 'scan' +
// context.scan_target 'bill'). A bill line is added ONLY for the item the request's barcode names;
// speech alone never adds anything. Supabase and the text model are mocked: the model must never be
// called here.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import type { CatalogueItem } from '../../contracts/types.ts';
import { VoiceRequestSchema, VoiceResponseSchema, type VoiceContext } from '../../contracts/voice.ts';
import { makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { clarifyText } from '../echo-text.ts';
import { runPipeline } from '../pipeline.ts';
import { extractBillNo } from '../scan-bill.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from './fake-backend.ts';

const PARLE = '8900000000029'; // Parle-G 55 g
const MAGGI = '8900000000036'; // Maggi Noodles 70 g
const BREAD = '8900000000043'; // Modern Bread 400 g (out of stock)
const UNKNOWN = '6291007901085';
const JPEG = '/9j/' + 'A'.repeat(400);

function catalogue(): CatalogueItem[] {
  const gt: Record<string, string> = { 'sp-parle55': PARLE, 'sp-maggi': MAGGI, 'sp-bread': BREAD };
  return makeCatalogue().map((c) => (gt[c.shop_product_id] ? { ...c, gtin: gt[c.shop_product_id] } : c));
}

interface Opts {
  barcode?: string;
  pending?: VoiceContext['pending'];
  active?: number | null;
  open?: number[];
  target?: 'bill' | 'stock';
  image?: boolean;
  ui?: 'en' | 'ta' | 'hi';
}

async function run(text: string, o: Opts = {}) {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: catalogue() });
  const fm = fetchMock({ llm: () => [{ name: 'add_items', args: { items: [{ shop_product_id: 'sp-parle55', qty: 50, unit: 'pcs', spoken: 'x', confidence: 1 }] } }] });
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: '2026-12-11', language_hint: 'en', ui_language: o.ui ?? 'en',
    ...(o.barcode ? { barcode: o.barcode } : {}),
    ...(o.image ? { image_base64: JPEG, image_mime: 'image/jpeg' } : {}),
    context: {
      mode: 'scan', scan_target: o.target ?? 'bill', open_bills: o.open ?? [1], active_bill: o.active === undefined ? 1 : o.active,
      ...(o.pending ? { pending: o.pending } : {}),
    },
  });
  const res = await runPipeline({
    client: fb.client, userId: USER_ID, request,
    env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['text-model'], visionModels: ['vision-a'], fetchImpl: fm.fetchImpl },
  });
  expect(VoiceResponseSchema.safeParse(res.response).success).toBe(true);
  return { intents: res.response.intents, res: res.response, debug: res.debug, llmCalls: fm.llmCalls() };
}

const types = (intents: readonly Intent[]) => intents.map((i) => i.type);
const addLines = (intents: readonly Intent[]) => intents.flatMap((i) => (i.type === 'add_items' ? i.items : []));
const oneAsk = (intents: readonly Intent[]) => {
  expect(intents).toHaveLength(1);
  expect(intents[0]!.type).toBe('ask_clarification');
  return intents[0] as Extract<Intent, { type: 'ask_clarification' }>;
};
const STOCK_WRITES = ['receive_stock', 'set_price', 'add_product'];

beforeEach(() => clearCatalogueCache());

describe('speech alone never adds a line (the guard against the old bug)', () => {
  for (const text of ['Parle-G fifty', 'Parle-G fifty fifty and surpa.', 'Parle-G, Parle-G, ninety rupees, ten.', 'add ten Maggi to bill one', 'pathu Tata salt']) {
    it(`no barcode: "${text}" -> "Point the camera at the barcode.", nothing added, no model`, async () => {
      const { intents, llmCalls } = await run(text);
      expect(oneAsk(intents)).toMatchObject({ question: 'Point the camera at the barcode.', options: [] });
      expect(llmCalls).toBe(0);
    });
    it(`unknown barcode: "${text}" -> "Not in your shop yet…", nothing added`, async () => {
      const { intents } = await run(text, { barcode: UNKNOWN });
      expect(oneAsk(intents)).toMatchObject({ question: 'Not in your shop yet. Add it from Stock first.', options: [] });
    });
  }

  it('a photo never names the item here (no vision call)', async () => {
    const { intents, llmCalls } = await run('idha pathu', { image: true });
    expect(oneAsk(intents).question).toBe('Point the camera at the barcode.');
    expect(llmCalls).toBe(0);
  });

  it('an invalid barcode is no barcode', async () => {
    const { intents, debug } = await run('ten', { barcode: '8900000000020' });
    expect(oneAsk(intents).question).toBe('Point the camera at the barcode.');
    expect(debug.barcode).toMatchObject({ status: 'invalid' });
  });
});

describe('known barcode + a quantity -> add_items for that item only', () => {
  it('"ten" -> 10 x Parle-G on the active bill', async () => {
    const { intents, res, llmCalls } = await run('ten', { barcode: PARLE });
    expect(intents).toEqual([{ type: 'add_items', items: [{ shop_product_id: 'sp-parle55', qty: 10, unit: 'pcs', spoken: 'Parle-G 55 g', confidence: 1 }] }]);
    expect(llmCalls).toBe(0);
    expect(res.fast_path).toBe(true);
    expect(res.timings.barcode_hit).toBe(true);
  });

  it('"add ten of these to bill one" -> switch_bill 1 + add_items (counter shape)', async () => {
    const { intents } = await run('add ten of these to bill one', { barcode: PARLE, active: 2, open: [1, 2] });
    expect(types(intents)).toEqual(['switch_bill', 'add_items']);
    expect(intents[0]).toEqual({ type: 'switch_bill', bill_no: 1 });
    expect(addLines(intents)).toMatchObject([{ shop_product_id: 'sp-parle55', qty: 10 }]);
  });

  it('"idhu pathu bill onnukku add pannikko" -> bill 1, 10', async () => {
    const { intents } = await run('idhu pathu bill onnukku add pannikko', { barcode: MAGGI, active: null, open: [] });
    expect(intents[0]).toEqual({ type: 'switch_bill', bill_no: 1 });
    expect(addLines(intents)).toMatchObject([{ shop_product_id: 'sp-maggi', qty: 10 }]);
  });

  it('"order one" is "bill one" in this sheet', async () => {
    const { intents } = await run('rendu, order one', { barcode: MAGGI, active: 2, open: [1, 2] });
    expect(intents[0]).toEqual({ type: 'switch_bill', bill_no: 1 });
    expect(addLines(intents)).toMatchObject([{ shop_product_id: 'sp-maggi', qty: 2 }]);
  });

  it('"rendu" -> 2; "bill 3, anju" -> bill 3', async () => {
    expect(addLines((await run('rendu', { barcode: MAGGI })).intents)).toMatchObject([{ qty: 2 }]);
    const { intents } = await run('bill 3, anju', { barcode: MAGGI });
    expect(intents[0]).toEqual({ type: 'switch_bill', bill_no: 3 });
    expect(addLines(intents)).toMatchObject([{ qty: 5 }]);
  });

  it('naming the same item as the barcode is fine', async () => {
    expect(addLines((await run('Parle-G ten', { barcode: PARLE })).intents)).toMatchObject([{ shop_product_id: 'sp-parle55', qty: 10 }]);
  });

  it('an out-of-stock item is still added (the counter warns but allows)', async () => {
    expect(addLines((await run('one', { barcode: BREAD })).intents)).toMatchObject([{ shop_product_id: 'sp-bread', qty: 1 }]);
  });

  it('never a stock write, never the model', async () => {
    for (const t of ['ten', 'pathu vandhu iruku', 'pudhu item Tiger biscuit, pathu', 'rate 12', 'Parle-G stock add 10']) {
      const { intents, llmCalls } = await run(t, { barcode: PARLE });
      expect(intents.some((i) => STOCK_WRITES.includes(i.type)), t).toBe(false);
      expect(llmCalls, t).toBe(0);
    }
  });
});

describe('known barcode, no usable quantity -> "How many?"', () => {
  it('nothing said about a number', async () => {
    const a = oneAsk((await run('add this to the bill', { barcode: PARLE })).intents);
    expect(a).toMatchObject({ question: 'How many?', options: [{ shop_product_id: 'sp-parle55' }], then: 'add_items' });
    expect(a.qty).toBeUndefined();
  });

  it('a doubled number ("fifty fifty") and two different numbers are doubts', async () => {
    for (const t of ['fifty fifty', 'ten, twenty']) expect(oneAsk((await run(t, { barcode: PARLE })).intents).question).toBe('How many?');
  });

  it('the question keeps the bill that was named', async () => {
    expect(oneAsk((await run('bill two', { barcode: PARLE, open: [1, 2] })).intents)).toMatchObject({ question: 'How many?', bill_no: 2 });
  });

  it('a quantity over 200 asks for a confirm (the chip carries it)', async () => {
    expect(oneAsk((await run('three hundred', { barcode: PARLE })).intents)).toMatchObject({ question: clarifyText('en', 'scan_big'), qty: 300, then: 'add_items' });
  });

  it('pending.qty_for: "ten" after the prompt adds 10 (barcode still in view)', async () => {
    const { intents } = await run('ten', { barcode: PARLE, pending: { qty_for: { shop_product_id: 'sp-parle55', gtin: PARLE } } });
    expect(addLines(intents)).toMatchObject([{ shop_product_id: 'sp-parle55', qty: 10 }]);
  });

  it('pending.qty_for after the code left the camera: its own barcode is re-checked', async () => {
    const { intents } = await run('ten', { pending: { qty_for: { shop_product_id: 'sp-parle55', gtin: PARLE, bill_no: 2 } }, open: [1, 2] });
    expect(types(intents)).toEqual(['switch_bill', 'add_items']);
    expect(addLines(intents)).toMatchObject([{ shop_product_id: 'sp-parle55', qty: 10 }]);
  });

  it('pending.qty_for that its barcode does not name (or no barcode) adds nothing', async () => {
    for (const pending of [{ qty_for: { shop_product_id: 'sp-maggi', gtin: PARLE } }, { qty_for: { shop_product_id: 'sp-maggi' } }]) {
      const { intents } = await run('ten', { pending });
      expect(addLines(intents)).toEqual([]);
    }
  });

  it('pending.qty_for for another item than the barcode in view: the barcode wins', async () => {
    const { intents } = await run('ten', { barcode: MAGGI, pending: { qty_for: { shop_product_id: 'sp-parle55', gtin: PARLE } } });
    expect(addLines(intents)).toMatchObject([{ shop_product_id: 'sp-maggi', qty: 10 }]);
  });
});

describe('other rules', () => {
  it('words naming a different item than the barcode -> the conflict question, nothing added', async () => {
    const a = oneAsk((await run('Maggi ten', { barcode: PARLE })).intents);
    expect(a).toMatchObject({ question: clarifyText('en', 'scan_which'), then: 'add_items', qty: 10 });
    expect(a.options[0]).toMatchObject({ shop_product_id: 'sp-parle55' });
    expect(a.options.map((o) => o.shop_product_id)).toContain('sp-maggi');
  });

  it('bill commands are dropped', async () => {
    for (const t of ['bill one close', 'cash', 'cancel bill 2', 'paid']) {
      const { intents } = await run(t, { barcode: PARLE });
      expect(types(intents).some((x) => ['close_bill', 'cancel_bill', 'mark_paid'].includes(x)), t).toBe(false);
      expect(addLines(intents), t).toEqual([]);
    }
    expect(oneAsk((await run('bill close pannu')).intents).question).toBe(clarifyText('en', 'scan_bill_only'));
  });

  it('Tamil / Hindi replies', async () => {
    expect(oneAsk((await run('ten', { ui: 'ta' })).intents).question).toBe(clarifyText('ta', 'scan_bill_point'));
    expect(oneAsk((await run('ten', { barcode: UNKNOWN, ui: 'hi' })).intents).question).toBe(clarifyText('hi', 'scan_bill_unknown'));
  });

  it('target stock (or absent) is the old stock sheet: "ten" with a barcode is a receipt', async () => {
    const { intents } = await run('ten', { barcode: PARLE, target: 'stock' });
    expect(types(intents)).toEqual(['receive_stock']);
  });

  it('bill number extraction', () => {
    expect(extractBillNo('add ten of these to bill one').bill_no).toBe(1);
    expect(extractBillNo('idhu pathu bill onnukku add pannikko').bill_no).toBe(1);
    expect(extractBillNo('order one').bill_no).toBe(1);
    expect(extractBillNo('bill number 3 la').bill_no).toBe(3);
    expect(extractBillNo('order 4821').bill_no).toBeNull();
    expect(extractBillNo('ten').bill_no).toBeNull();
  });
});
