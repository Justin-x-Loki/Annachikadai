// New-item reply fix (round3-finale):
//  1. the spoken reply of a new-item card describes the CARD (alternatives are on the card only);
//  2. an item of the same name already in the shop ranks first and is said first;
//  3. the counter (no scan sheet): "new item" is always a new-item card, never a receipt / rate.
// The scan fixture has the production alias "britannia" -> Britannia Good Day Cashew 75 g; case 2 adds
// the live shop's owner-made "britannia 50 50" (100 g), in both spellings.
import { beforeEach, describe, expect, it } from 'vitest';

import type { CatalogueItem } from '../../contracts/types.ts';
import type { Intent } from '../../contracts/intents.ts';
import { VoiceRequestSchema, VoiceResponseSchema } from '../../contracts/voice.ts';
import { echoBrandItems, ownBritannia5050, scanAliases, scanCatalogue } from '../../lang/__fixtures__/scan-catalogue.ts';
import { nameKeys, rankAlternatives, sameName } from '../alt-rank.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { buildEcho } from '../echo-text.ts';
import { detectNewItem, parseNewItem } from '../new-item.ts';
import { runPipeline } from '../pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID, type FetchMock } from './fake-backend.ts';

const TODAY = '2026-12-11';
const GTIN = '6291007901085';
const LIVE = 'pudhu item Britannia 50-50, pathu packet, pathu rubai';
const CARD = 'New item: Britannia 50-50, ₹10, 10 packets. Please confirm';
const ALREADY = 'Already in your shop: britannia 50 50 100 g. Add stock to it, or confirm to create a new item.';

type LlmAnswer = (body: FetchMock['llmBodies'][number]) => { name: string; args: unknown }[] | Response;
const fails: LlmAnswer = () => new Response(JSON.stringify({ error: { message: 'upstream down' } }), { status: 502 });
const reads5050: LlmAnswer = () => [{ name: 'report_new_item', args: { name: 'Britannia 50-50', brand: 'Britannia', pack_size: null, unit: null, rate_rupees: 10, mrp_rupees: null, qty: 10, is_loose: false, expiry_phrase: null } }];

async function run(text: string, opts: { scan?: boolean; llm?: LlmAnswer; extra?: CatalogueItem[]; barcode?: string; language?: 'en' | 'ta' | 'hi'; image?: boolean } = {}) {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: [...scanCatalogue(), ...echoBrandItems(), ...(opts.extra ?? [])], aliases: scanAliases() });
  const fm = fetchMock({ llm: opts.llm ?? fails });
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: TODAY, language_hint: 'en', ui_language: opts.language ?? 'en',
    ...(opts.barcode ? { barcode: opts.barcode } : {}),
    context: { open_bills: [1], active_bill: 1, ...(opts.scan ? { mode: 'scan', scan_target: 'stock' } : {}) },
  });
  const r = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['text-model', 'fallback-model'], fetchImpl: fm.fetchImpl } });
  expect(VoiceResponseSchema.safeParse(r.response).success).toBe(true);
  return { res: r.response, fm, debug: r.debug };
}

const only = (intents: readonly Intent[]) => {
  expect(intents).toHaveLength(1);
  expect(intents[0]!.type).toBe('add_product');
  return intents[0] as Extract<Intent, { type: 'add_product' }>;
};
const noReceipt = (intents: readonly Intent[]) => expect(intents.some((i) => i.type === 'receive_stock' || i.type === 'set_price')).toBe(false);

beforeEach(() => clearCatalogueCache());

describe('1: the reply describes the new-item card, not its first alternative', () => {
  for (const [label, llm] of [['model answers', reads5050], ['model down', fails]] as const) {
    it(`scan mode, live sentence (${label}): card line, Good Day only on the card`, async () => {
      const { res } = await run(LIVE, { scan: true, llm, barcode: GTIN });
      const a = only(res.intents);
      expect(a).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 10, gtin: GTIN });
      expect(a.alternatives?.map((x) => x.shop_product_id)).toContain('sp-goodday');
      expect(res.echo_text).toBe(CARD);
      expect(res.echo_text).not.toMatch(/Good Day|Is this/);
    });
  }

  it('ta / hi: the card line in the UI language', async () => {
    expect((await run(LIVE, { scan: true, language: 'ta' })).res.echo_text).toBe('புது பொருள்: Britannia 50-50, ₹10, 10 பாக்கெட். உறுதி செய்யுங்க');
    expect((await run(LIVE, { scan: true, language: 'hi' })).res.echo_text).toBe('नया आइटम: Britannia 50-50, ₹10, 10 पैकेट. कन्फर्म कीजिए');
  });

  it('parts not known are left out; the empty card keeps its own line', async () => {
    expect((await run('Britannia fifty fifty, a new item.', { scan: true })).res.echo_text).toBe('New item: Britannia 50-50. Please confirm');
    expect((await run('Add a new item for this barcode please.', { scan: true, barcode: GTIN })).res.echo_text).toBe('New item: say or type its name.');
  });

  it('echo unit: a voice card with an unrelated alternative is not "Is this …?"; a photo read still is', () => {
    const ap: Extract<Intent, { type: 'add_product' }> = { type: 'add_product', name: 'Britannia 50-50', price_paise: 1000, qty: 10, needs_confirm: true, alternatives: [{ shop_product_id: 'sp-goodday', label: 'Britannia Good Day Cashew 75 g' }] };
    const echo = (i: Intent) => buildEcho({ mode: 'owner', language: 'en', intents: [i], byId: new Map(scanCatalogue().map((c) => [c.shop_product_id, c])), context: { open_bills: [] }, today: TODAY });
    expect(echo({ ...ap, source: 'voice' })).toBe(CARD);
    expect(echo({ ...ap })).toBe(CARD);
    expect(echo({ ...ap, source: 'image' })).toBe('Is this Britannia Good Day Cashew 75 g?');
  });
});

describe('2: an item of the same name already in the shop', () => {
  for (const spelling of ['britannia 50 50', 'Britannia 50-50']) {
    for (const scan of [true, false]) {
      it(`"${spelling}" in the shop, ${scan ? 'scan mode' : 'counter'}: offered first, said first`, async () => {
        const { res } = await run(LIVE, { scan, llm: reads5050, extra: [ownBritannia5050(spelling)] });
        const a = only(res.intents);
        expect(a.name).toBe('Britannia 50-50');
        expect(a.alternatives?.[0]?.shop_product_id).toBe('sp-own5050');
        // The alias hit (Good Day) ranks below the real name match.
        const ids = a.alternatives!.map((x) => x.shop_product_id);
        if (ids.includes('sp-goodday')) expect(ids.indexOf('sp-goodday')).toBeGreaterThan(0);
        expect(res.echo_text).toBe(ALREADY.replace('britannia 50 50', spelling));
        noReceipt(res.intents);
      });
    }
  }

  it('the model down (deterministic reading) and "fifty fifty" spoken: the same', async () => {
    const { res } = await run('Pudhu item Britannia fifty fifty, onnu pathu roopai, add ten.', { scan: true, llm: fails, extra: [ownBritannia5050()] });
    expect(only(res.intents).alternatives?.[0]?.shop_product_id).toBe('sp-own5050');
    expect(res.echo_text).toBe(ALREADY);
  });

  it('ta / hi "already" lines', async () => {
    expect((await run(LIVE, { scan: true, language: 'ta', extra: [ownBritannia5050()] })).res.echo_text).toBe(
      'ஏற்கனவே உங்க கடையில இருக்கு: britannia 50 50 100 g. அதுக்கு ஸ்டாக் சேருங்க, இல்லை புது பொருளா சேர்க்க உறுதி செய்யுங்க.',
    );
    expect((await run(LIVE, { scan: true, language: 'hi', extra: [ownBritannia5050()] })).res.echo_text).toBe(
      'आपकी दुकान में पहले से है: britannia 50 50 100 g. उसमें स्टॉक जोड़िए, या नया आइटम बनाने के लिए कन्फर्म कीजिए।',
    );
  });

  it('a variant of a stocked name is not "already" (Maska Chaska vs britannia 50 50), still offered first', async () => {
    const { res } = await run('pudhu item Britannia fifty fifty maska chaska, pathu packet', { scan: true, extra: [ownBritannia5050()] });
    const a = only(res.intents);
    expect(a.alternatives?.[0]?.shop_product_id).toBe('sp-own5050');
    expect(res.echo_text).toMatch(/^New item: Britannia 50-50 maska chaska/i);
  });

  it('name normalising: case, punctuation, number words, pack sizes', () => {
    const k = nameKeys('Britannia 50-50').join(' ');
    for (const n of ['britannia 50 50', 'BRITANNIA 50-50', 'Britannia fifty fifty', 'britannia 50 50 100 g', 'Britannia 50-50 100g']) expect(nameKeys(n).join(' '), n).toBe(k);
    expect(sameName('Britannia 50-50', 'britannia 50 50 100 g')).toBe(true);
    expect(sameName('good day', 'Britannia Good Day Cashew 75 g', 'Britannia')).toBe(true);
    // A name that is only the brand is not "the same item".
    expect(sameName('Maggi', 'Maggi 2-Minute Noodles 70 g', 'Maggi')).toBe(false);
    expect(sameName('Britannia', 'Britannia Good Day Cashew 75 g', 'Britannia')).toBe(false);
    expect(sameName('Britannia 50-50', 'Britannia Good Day Cashew 75 g', 'Britannia')).toBe(false);
  });

  it('ranking: same name, then shared name words, then a bare brand / alias hit', () => {
    const c = (id: string, name: string, score: number, brand: string | null = 'Britannia') => ({ shop_product_id: id, label: name, name, brand, score });
    const got = rankAlternatives('Britannia 50-50', [c('goodday', 'Britannia Good Day Cashew 75 g', 0.95), c('maska', 'Britannia 50-50 Maska Chaska 120 g', 0.5)], [c('own', 'britannia 50 50', 0, null)]);
    expect(got.map((x) => x.shop_product_id)).toEqual(['own', 'maska', 'goodday']);
  });
});

describe('3: the counter (no context.mode): "new item" is always a new-item card', () => {
  it('the live sentence on the catalogue with the "britannia" alias: add_product, never Good Day ×10 + ₹10', async () => {
    const { res, fm } = await run(LIVE, { llm: reads5050 });
    const a = only(res.intents);
    expect(a).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 10, needs_confirm: true, source: 'voice' });
    expect(a.gtin).toBeUndefined();
    expect(fm.llmCalls()).toBe(1);
    expect(res.echo_text).toBe(CARD);
  });

  it('model down: the deterministic reading, same card', async () => {
    const { res } = await run(LIVE);
    expect(only(res.intents)).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, qty: 10 });
    expect(res.model).toBeNull();
  });

  it.each([
    'Pudhu item Britannia fifty fifty, onnu pathu roopai, add ten.',
    'Britannia fifty fifty, a new item.',
    'naya saman Britannia 50-50, das rupaye, das packet',
    'new product Britannia 50-50, ten rupees, ten packets',
    'puthu porul Britannia 50-50, pathu packet',
  ])('"%s" -> add_product', async (text) => {
    const { res } = await run(text);
    expect(only(res.intents).name).toBe('Britannia 50-50');
  });

  it('a stocked name said as new at the counter: a card offering the stocked item, not a receipt', async () => {
    const { res } = await run('pudhu item Good Day Cashew, 35 rubai, 10 packet');
    const a = only(res.intents);
    expect(a.alternatives?.[0]?.shop_product_id).toBe('sp-goodday');
    expect(res.echo_text).toBe('Already in your shop: Britannia Good Day Cashew 75 g. Add stock to it, or confirm to create a new item.');
  });

  it('a barcode at the counter is not attached (unchanged)', async () => {
    const { res } = await run(LIVE, { barcode: GTIN });
    expect(only(res.intents).gtin).toBeUndefined();
  });

  it('two new items at the counter: neither becomes a receipt', async () => {
    const { res } = await run('pudhu item Britannia 50-50, pathu packet. pudhu item Good Day Cashew, anju packet');
    noReceipt(res.intents);
    expect(res.intents.some((i) => i.type === 'add_product')).toBe(true);
  });

  it.each(['new bill', 'naya bill', 'puthu bill', 'new customer', 'idhu new ah?', 'pudhusa bill podu', 'Milk Bikis new stock', 'naya maal aaya, pathu Milk Bikis'])(
    '"%s" never opens a new-item card',
    async (text) => {
      expect(detectNewItem(text, { strict: true })).toBeNull();
      const { res } = await run(text, { llm: () => [] });
      expect(res.intents.some((i) => i.type === 'add_product')).toBe(false);
    },
  );

  it('fallback reading: "5 rupaye 20 packet" is ₹5 and 20 packets (a currency suffix is not the next number\'s prefix)', () => {
    expect(parseNewItem('Tiger biscuit 5 rupaye 20 packet', TODAY)).toMatchObject({ name: 'Tiger biscuit', price_paise: 500, mrp_paise: null, qty: 20 });
    expect(parseNewItem('Tiger biscuit, rupees 5, MRP rupees 6', TODAY)).toMatchObject({ price_paise: 500, mrp_paise: 600 });
  });

  it('"new stock" / "naya maal" stay receipts', async () => {
    expect((await run('naya maal aaya, pathu Milk Bikis')).res.intents.map((i) => i.type)).toContain('receive_stock');
  });
});
