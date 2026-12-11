// Item C: small talk in the scan sheet (stock target). The line: a hint with NO chips only when no
// content word is left after the scan filler is dropped (or the only words are short and matched
// nothing better than a weak fuzzy hit); any product attempt keeps its "which one?" chips, now with
// the "say 'new item'" text. The counter is covered by counter-unchanged.test.ts.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import { VoiceRequestSchema, type VoiceContext } from '../../contracts/voice.ts';
import { echoBrandItems, scanAliases, scanCatalogue } from '../../lang/__fixtures__/scan-catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { clarifyText } from '../echo-text.ts';
import { runPipeline } from '../pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from './fake-backend.ts';

const UNKNOWN = '6291007901085';
const HINT = "Say the item name and how many came in, or say 'new item'.";
const WHICH_NEW = "Which one is it? If it is not in the list, say 'new item' and its name.";

async function run(text: string, o: { barcode?: string; pending?: VoiceContext['pending']; ui?: 'en' | 'ta' } = {}) {
  clearCatalogueCache();
  const cat = [...scanCatalogue(), ...echoBrandItems()];
  const fb = fakeClient({ catalogue: cat.map((c) => (c.shop_product_id === 'sp-parle130' ? { ...c, gtin: '8900000000029' } : c)), aliases: scanAliases() });
  const fm = fetchMock({ llm: () => [] });
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: '2026-12-11', language_hint: 'en', ui_language: o.ui ?? 'en',
    ...(o.barcode ? { barcode: o.barcode } : {}),
    context: { mode: 'scan', scan_target: 'stock', open_bills: [1], active_bill: 1, ...(o.pending ? { pending: o.pending } : {}) },
  });
  const res = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
  return { intents: res.response.intents, llmCalls: fm.llmCalls() };
}
const asks = (i: readonly Intent[]) => i.filter((x): x is Extract<Intent, { type: 'ask_clarification' }> => x.type === 'ask_clarification');

beforeEach(() => clearCatalogueCache());

describe('conversational -> one hint, no chips', () => {
  for (const text of ['Can you scan this barcode?', 'Barcode.', 'please', 'ok scan it', 'Can you scan this?', 'hello, can you scan']) {
    for (const barcode of [undefined, UNKNOWN]) {
      it(`"${text}" ${barcode ? 'with an unknown barcode' : 'no barcode'}`, async () => {
        const { intents, llmCalls } = await run(text, { barcode });
        expect(intents).toHaveLength(1);
        expect(intents[0]).toMatchObject({ type: 'ask_clarification', question: HINT, options: [] });
        expect(llmCalls).toBe(0);
      });
    }
  }
  it('Tamil hint', async () => {
    expect((await run('Barcode.', { ui: 'ta' })).intents[0]).toMatchObject({ question: clarifyText('ta', 'scan_hint'), options: [] });
  });
});

describe('a product attempt heard badly keeps its chips', () => {
  it('"Britannia kutte." -> which one, Britannia chips, new-item text', async () => {
    const a = asks((await run('Britannia kutte.')).intents);
    expect(a).toHaveLength(1);
    expect(a[0]!.question).toBe(WHICH_NEW);
    expect(a[0]!.options.map((o) => o.shop_product_id)).toEqual(expect.arrayContaining(['sp-goodday', 'sp-bikis']));
    expect(a[0]!.options.length).toBeLessThanOrEqual(5);
  });

  it('"Britannia maska chaska, ten" -> chips with the quantity', async () => {
    const a = asks((await run('Britannia maska chaska, ten')).intents)[0]!;
    expect(a).toMatchObject({ question: WHICH_NEW, qty: 10 });
    expect(a.options.length).toBeGreaterThan(0);
  });

  it('"kutte biscuit" (unknown word + a product word) keeps chips', async () => {
    const a = asks((await run('kutte biscuit')).intents)[0]!;
    expect(a.options.length).toBeGreaterThan(0);
  });

  it('"Britannia fifty fifty" (no item is called 50-50) -> never locked, chips + new-item text', async () => {
    const { intents } = await run('Britannia fifty fifty');
    expect(intents.some((i) => i.type === 'receive_stock')).toBe(false);
    const a = asks(intents)[0]!;
    expect(a.question).toBe(WHICH_NEW);
    expect(a.options.map((o) => o.shop_product_id)).toEqual(expect.arrayContaining(['sp-goodday']));
  });

  it('"Milk Biggies ten" (mangled, one item sounds right) is still received', async () => {
    expect((await run('Milk Biggies ten')).intents).toMatchObject([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-bikis', qty: 10 }] }]);
  });

  it('a generic word ("milk") keeps the plain "Which one did you mean?"', async () => {
    expect(asks((await run('milk ten')).intents)[0]!.question).toBe(clarifyText('en', 'which'));
  });

  it('"this" with a known barcode still asks how many for that item', async () => {
    const a = asks((await run('Can you scan this?', { barcode: '8900000000029' })).intents)[0]!;
    expect(a).toMatchObject({ question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: 'sp-parle130' }] });
  });

  it('a question on screen still takes "twenty five"', async () => {
    expect((await run('twenty five', { pending: { qty_for: { shop_product_id: 'sp-bikis' } } })).intents).toMatchObject([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-bikis', qty: 25 }] }]);
  });
});
