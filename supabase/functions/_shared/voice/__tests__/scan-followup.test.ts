// Scan follow-up: the second webcam test, replayed. The owner wanted to receive 10 packs of
// "Britannia Milk Bikis 100 g" (in the catalogue, no barcode saved) with the scan sheet open; every
// spoken answer to a question was read as a new sentence. Each step below is one request, with the
// speech-to-text output verbatim and the question on screen sent as context.pending (as the app now
// does). Supabase, speech-to-text and the vision model are mocked.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import type { CatalogueItem } from '../../contracts/types.ts';
import { VoiceRequestSchema, VoiceResponseSchema, type VoiceContext } from '../../contracts/voice.ts';
import { echoBrandItems, scanAliases, scanCatalogue } from '../../lang/__fixtures__/scan-catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { clarifyText } from '../echo-text.ts';
import { runPipeline } from '../pipeline.ts';
import { capScanQuestions, extractOrdinal, genericFits } from '../scan.ts';
import { buildKeyterms, isKeytermEcho } from '../stt.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID, type FetchMock } from './fake-backend.ts';

const TODAY = '2026-12-11';
const JPEG = '/9j/' + 'A'.repeat(400);
/** The barcode on the pack in the webcam test (unknown to the shop). */
const GTIN = '4291261907085';
const BIKIS = 'sp-bikis';
const MILKS = ['sp-aavin', 'sp-taaza', 'sp-gold'];

/** Step 1: speech-to-text answered near-silent audio with our keyterm hint list. */
const ECHO =
  "Parle-G, Gold Winner, Idhayam, Aashirvaad, Sundrop, Daawat, MTR, India Gate, Tata Sampann, Madhur, Parle, Britannia, Aachi, KLF Coconad, MDH, Everest, Dalda, Aavin, Sunfeast, Amul, Bingo, Cadbury, Lays, Kurkure, Haldiram's, Vim, Colgate, Bisleri, Maaza, Comfort, Bru, Pepsodent, Ghadi, Cinthol.";

const isVision = (body: FetchMock['llmBodies'][number]): boolean =>
  (body.tools as { function: { name: string } }[]).some((t) => t.function.name === 'report_product');

const shopCatalogue = (): CatalogueItem[] => [...scanCatalogue(), ...echoBrandItems()];

interface RunOpts {
  pending?: VoiceContext['pending'];
  barcode?: string;
  image?: boolean;
  scan?: boolean;
  ui?: 'en' | 'ta' | 'hi';
}

async function run(text: string, opts: RunOpts = {}) {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: shopCatalogue(), aliases: scanAliases() });
  // The photo read fails (nothing readable), as in the webcam test.
  const fm = fetchMock({ llm: (body) => (isVision(body) ? [{ name: 'report_product', args: { name: '', brand: null, pack_size: null, unit: null, is_loose: false, mrp_paise: null, expiry: null, confidence: 0 } }] : []) });
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: TODAY, language_hint: 'en', ui_language: opts.ui ?? 'en',
    ...(opts.image ? { image_base64: JPEG, image_mime: 'image/jpeg' } : {}),
    ...(opts.barcode ? { barcode: opts.barcode } : {}),
    context: { open_bills: [1], active_bill: 1, ...(opts.scan === false ? {} : { mode: 'scan' }), ...(opts.pending ? { pending: opts.pending } : {}) },
  });
  const res = await runPipeline({
    client: fb.client, userId: USER_ID, request,
    env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['text-model'], visionModels: ['vision-a'], fetchImpl: fm.fetchImpl },
  });
  expect(VoiceResponseSchema.safeParse(res.response).success).toBe(true);
  const visionCalls = fm.llmBodies.filter(isVision).length;
  return { intents: res.response.intents, debug: res.debug, visionCalls, textLlmCalls: fm.llmCalls() - visionCalls };
}

type Ask = Extract<Intent, { type: 'ask_clarification' }>;
const asks = (intents: readonly Intent[]): Ask[] => intents.filter((i): i is Ask => i.type === 'ask_clarification');
const writes = (intents: readonly Intent[]) => intents.filter((i) => i.type === 'receive_stock');
const ids = (a: Ask) => a.options.map((o) => o.shop_product_id);

beforeEach(() => clearCatalogueCache());

/** Options of the "Which item is it?" question of step 8 (whatever the server offered; kept in order). */
let step8Options: string[] = [];

describe('the webcam test, step by step', () => {
  it('1. the keyterm hint list echoed back: nothing heard, no item questions', async () => {
    const { intents, textLlmCalls, debug } = await run(ECHO);
    expect(textLlmCalls).toBe(0);
    expect(writes(intents)).toEqual([]);
    expect(intents).toEqual([{ type: 'ask_clarification', question: clarifyText('en', 'scan_only'), options: [], spoken_phrase: ECHO, then: 'receive_stock' }]);
    expect(debug.notes.join(' ')).toContain('keyterm');
  });

  it('2. "Indha barcode-ukku pathu milk packets add pannikko." -> no write; one "which milk?" question with qty 10', async () => {
    const { intents } = await run('Indha barcode-ukku pathu milk packets add pannikko.');
    expect(writes(intents)).toEqual([]);
    const q = asks(intents);
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ question: clarifyText('en', 'which'), then: 'receive_stock', qty: 10 });
    expect(q[0]!.spoken_phrase.toLowerCase()).not.toContain('barcode');
    expect(ids(q[0]!)).toEqual(expect.arrayContaining([...MILKS, BIKIS]));
  });

  it('3. "Milk Biki\'s new stock." -> a receipt of Milk Bikis: "How many came in?" with that one item', async () => {
    const { intents } = await run("Milk Biki's new stock.");
    expect(intents).toEqual([expect.objectContaining({ type: 'ask_clarification', question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: BIKIS, label: 'Britannia Milk Bikis 100 g' }] })]);
    expect(asks(intents)[0]!.qty).toBeUndefined();
  });

  it('4. "Twenty five more new stock add to this barcode." answering "How many came in?" -> 25 Milk Bikis', async () => {
    const { intents } = await run('Twenty five more new stock add to this barcode.', { pending: { qty_for: { shop_product_id: BIKIS } } });
    expect(intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: BIKIS, qty: 25 }] }]);
  });

  it('5. "Milk pickies twenty five more add to this barcode." -> 25 (not 20) Milk Bikis; 25 is under the confirm threshold', async () => {
    const { intents } = await run('Milk pickies twenty five more add to this barcode.');
    expect(intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: BIKIS, qty: 25 }] }]);
    // Same with the question of step 3 still open: a product with its own number ignores pending.
    const again = await run('Milk pickies twenty five more add to this barcode.', { pending: { qty_for: { shop_product_id: 'sp-aavin' } } });
    expect(again.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: BIKIS, qty: 25 }] }]);
  });

  it('6. "Milk Biggies." -> single-option "How many came in?" for Milk Bikis', async () => {
    const { intents } = await run('Milk Biggies.');
    expect(asks(intents)).toHaveLength(1);
    expect(asks(intents)[0]).toMatchObject({ question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: BIKIS }] });
  });

  it('7. "The first one, Britannia Milk Pickies." with Milk Bikis first on screen -> Milk Bikis, no unknown-item question', async () => {
    const { intents } = await run('The first one, Britannia Milk Pickies.', { pending: { which: { options: [BIKIS, 'sp-aavin', 'sp-dairymilk'] } } });
    expect(intents).toHaveLength(1);
    expect(asks(intents)[0]).toMatchObject({ question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: BIKIS }] });
    // Without pending the ordinal is still dropped, never an item.
    const alone = await run('The first one, Britannia Milk Pickies.');
    expect(alone.intents).toHaveLength(1);
    expect(asks(alone.intents)[0]).toMatchObject({ question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: BIKIS }] });
  });

  it('8. "Ten." with the unknown barcode and an unreadable photo -> "Which item is it?" with qty 10 and the barcode (unchanged)', async () => {
    const { intents, visionCalls } = await run('Ten.', { barcode: GTIN, image: true });
    expect(visionCalls).toBe(1);
    expect(intents).toHaveLength(1);
    const q = asks(intents)[0]!;
    expect(q).toMatchObject({ question: clarifyText('en', 'name'), then: 'receive_stock', qty: 10, gtin: GTIN });
    step8Options = ids(q);
    expect(step8Options.length).toBeGreaterThan(0);
  });

  it('9. "Britannia Milk Pickies." answering step 8 -> 10 Milk Bikis received, carrying the barcode', async () => {
    const pending = { which: { options: step8Options, qty: 10, gtin: GTIN } };
    const { intents, visionCalls } = await run('Britannia Milk Pickies.', { barcode: GTIN, image: true, pending });
    expect(visionCalls).toBe(0);
    expect(intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: BIKIS, qty: 10, gtin: GTIN }] }]);
  });

  it('10. "Twenty." answering step 8 (no product) -> the same question again, now with qty 20 (photo not re-read)', async () => {
    const pending = { which: { options: step8Options, qty: 10, gtin: GTIN } };
    const { intents, visionCalls } = await run('Twenty.', { barcode: GTIN, image: true, pending });
    expect(visionCalls).toBe(0);
    expect(writes(intents)).toEqual([]);
    expect(intents).toHaveLength(1);
    const q = asks(intents)[0]!;
    expect(q).toMatchObject({ then: 'receive_stock', qty: 20, gtin: GTIN });
    expect(ids(q)).toEqual(step8Options);
  });

  it('11. "Add those to Britannia Milk Biggies." -> Milk Bikis: received with the question\'s qty, or asked how many', async () => {
    const withQty = await run('Add those to Britannia Milk Biggies.', { pending: { which: { options: step8Options, qty: 20, gtin: GTIN } } });
    expect(withQty.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: BIKIS, qty: 20, gtin: GTIN }] }]);
    const noQty = await run('Add those to Britannia Milk Biggies.');
    expect(noQty.intents).toEqual([expect.objectContaining({ question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: BIKIS, label: 'Britannia Milk Bikis 100 g' }] })]);
  });
});

describe('answering "How many came in?" (pending.qty_for)', () => {
  const qtyFor = { qty_for: { shop_product_id: BIKIS, gtin: GTIN, expiry: '2027-01-31' } };

  it('a number with filler is that item, with the prompt\'s barcode and expiry', async () => {
    for (const t of ['pathu', 'pathu packets vandhu iruku', 'ten packets add pannikko', 'das']) {
      const { intents } = await run(t, { pending: qtyFor });
      expect(intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: BIKIS, qty: 10, expiry: '2027-01-31', gtin: GTIN }] }]);
    }
  });

  it('the big-quantity rule still applies; a doubled number is asked again; no pending = old behaviour', async () => {
    const big = await run('three hundred', { pending: qtyFor });
    expect(asks(big.intents)[0]).toMatchObject({ question: clarifyText('en', 'scan_big'), qty: 300, options: [{ shop_product_id: BIKIS }] });
    const doubled = await run('fifty fifty', { pending: qtyFor });
    expect(writes(doubled.intents)).toEqual([]);
    expect(asks(doubled.intents)[0]).toMatchObject({ question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: BIKIS }] });
    const none = await run('pathu');
    expect(writes(none.intents)).toEqual([]);
  });

  it('pending is ignored outside the scan sheet', async () => {
    const { intents } = await run('pathu', { scan: false, pending: qtyFor });
    expect(writes(intents)).toEqual([]);
  });

  it('a malformed pending is ignored, never a bad request', () => {
    const parsed = VoiceRequestSchema.parse({ text: 'x', mode: 'owner', shop_id: SHOP_ID, context: { open_bills: [], mode: 'scan', pending: { which: { options: [] } } } });
    expect(parsed.context.pending).toBeUndefined();
  });
});

describe('answering "Which one did you mean?" (pending.which)', () => {
  const which = { which: { options: ['sp-aavin', 'sp-taaza', 'sp-gold'], qty: 12 } };

  it('ordinals pick that chip, with the question\'s quantity', async () => {
    const cases: [string, string][] = [
      ['first one', 'sp-aavin'], ['the first', 'sp-aavin'], ['first', 'sp-aavin'], ['mudhal', 'sp-aavin'], ['mudhalavadhu', 'sp-aavin'], ['pehla wala', 'sp-aavin'],
      ['number one', 'sp-aavin'], ['option one', 'sp-aavin'], ['second one', 'sp-taaza'], ['rendavadhu', 'sp-taaza'], ['doosra', 'sp-taaza'], ['number two', 'sp-taaza'], ['third one', 'sp-gold'],
    ];
    for (const [t, id] of cases) {
      const { intents } = await run(t, { pending: which });
      expect(intents, t).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: id, qty: 12 }] }]);
    }
  });

  it('an ordinal with no quantity anywhere asks "How many came in?" for that chip; a number said now wins', async () => {
    const noQty = await run('the second one', { pending: { which: { options: which.which.options } } });
    expect(noQty.intents).toEqual([expect.objectContaining({ question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: 'sp-taaza', label: 'Amul Taaza Milk 500 ml' }] })]);
    const said = await run('first one, anju', { pending: which });
    expect(said.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-aavin', qty: 5 }] }]);
    const beyond = await run('fifth one', { pending: which });
    expect(writes(beyond.intents)).toEqual([]);
  });

  it('only a number keeps the question open with the new number; one chip left is received', async () => {
    const two = await run('twenty', { pending: which });
    expect(asks(two.intents)).toHaveLength(1);
    expect(asks(two.intents)[0]).toMatchObject({ qty: 20, then: 'receive_stock' });
    expect(ids(asks(two.intents)[0]!)).toEqual(which.which.options);
    const one = await run('twenty', { pending: { which: { options: ['sp-gold'], gtin: GTIN } } });
    expect(one.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-gold', qty: 20, gtin: GTIN }] }]);
  });

  it('a different product with its own quantity ignores pending', async () => {
    const { intents } = await run('Dairy Milk anju', { pending: which });
    expect(intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-dairymilk', qty: 5 }] }]);
  });
});

describe('generic product words in the scan sheet', () => {
  it('"milk" (an alias of Aavin Milk) is never written on its own: which milk, with the number', async () => {
    for (const t of ['pathu milk', 'ten milk packets', 'milk pathu vandhu iruku']) {
      const { intents } = await run(t);
      expect(writes(intents), t).toEqual([]);
      expect(asks(intents)[0]).toMatchObject({ question: clarifyText('en', 'which'), qty: 10 });
      expect(ids(asks(intents)[0]!)).toEqual(expect.arrayContaining(MILKS));
    }
    const amul = await run('pathu Amul milk');
    expect(writes(amul.intents)).toEqual([]);
    expect(ids(asks(amul.intents)[0]!)).toEqual(expect.arrayContaining(['sp-taaza', 'sp-gold']));
  });

  it('a specific name is still written: "Aavin milk", "Amul Gold Milk", "Dairy Milk"', async () => {
    expect((await run('pathu Aavin milk')).intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-aavin', qty: 10 }] }]);
    expect((await run('pathu Amul Gold Milk')).intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-gold', qty: 10 }] }]);
    expect((await run('pathu Dairy Milk')).intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-dairymilk', qty: 10 }] }]);
  });

  it('at the counter "pathu milk vandhachu" keeps the old behaviour (the alias)', async () => {
    const { intents } = await run('pathu milk vandhachu', { scan: false });
    expect(intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-aavin', qty: 10 }] }]);
  });
});

describe('at most two questions per utterance in the scan sheet', () => {
  it('three unclear items -> one "say one item at a time" (in the UI language)', async () => {
    const { intents } = await run('milk, Britannia, Amul');
    expect(intents).toEqual([{ type: 'ask_clarification', question: clarifyText('en', 'scan_one'), options: [], spoken_phrase: 'milk, Britannia, Amul', then: 'receive_stock' }]);
    const ta = await run('milk, Britannia, Amul', { ui: 'ta' });
    expect(asks(ta.intents)[0]!.question).toBe(clarifyText('ta', 'scan_one'));
    expect(clarifyText('hi', 'scan_one')).not.toBe(clarifyText('en', 'scan_one'));
  });

  it('two questions pass; certain receipts are kept next to the one question', () => {
    const ask = (n: number): Intent => ({ type: 'ask_clarification', question: 'q', options: [], spoken_phrase: String(n), then: 'receive_stock' });
    const rs: Intent = { type: 'receive_stock', items: [{ shop_product_id: 'a', qty: 1 }] };
    expect(capScanQuestions([ask(1), ask(2)], 'one', 's', [])).toHaveLength(2);
    expect(capScanQuestions([rs, ask(1), ask(2), ask(3)], 'one', 's', [])).toEqual([rs, { type: 'ask_clarification', question: 'one', options: [], spoken_phrase: 's', then: 'receive_stock' }]);
  });
});

describe('helpers', () => {
  const terms = [...buildKeyterms(shopCatalogue().map((c) => c.brand ?? '')), 'Parle'];

  it('isKeytermEcho: the 34-term webcam transcript is an echo; real speech is not', () => {
    expect(isKeytermEcho(ECHO, terms)).toBe(true);
    expect(isKeytermEcho('Parle-G, Britannia, Aavin, Amul, Cadbury', terms)).toBe(false); // < 6 pieces
    expect(isKeytermEcho('Parle-G ten, Britannia, Aavin, Amul, Cadbury, Colgate', terms)).toBe(false); // a number
    expect(isKeytermEcho('Parle-G, Britannia, Aavin, Amul, Cadbury, Colgate vandhachu', terms)).toBe(false); // a verb
    expect(isKeytermEcho('Parle-G, Milk Bikis, Good Day, Taaza, Dairy Milk, Gold Milk, Monaco', terms)).toBe(false); // mostly not hint terms
    expect(isKeytermEcho('', terms)).toBe(false);
  });

  it('at the counter an echo is "nothing heard" too (no items, no LLM)', async () => {
    const { intents, textLlmCalls } = await run(ECHO, { scan: false });
    expect(textLlmCalls).toBe(0);
    expect(intents.map((i) => i.type)).toEqual(['ask_clarification']);
    expect(asks(intents)[0]!.question).toBe(clarifyText('en', 'repeat'));
  });

  it('extractOrdinal', () => {
    expect(extractOrdinal('The first one, Britannia Milk Pickies.')).toEqual({ text: ', , Britannia Milk Pickies.', ordinal: 1 });
    expect(extractOrdinal('pehla wala').ordinal).toBe(1);
    expect(extractOrdinal('doosra').ordinal).toBe(2);
    expect(extractOrdinal('option two').ordinal).toBe(2);
    expect(extractOrdinal('mudhalavadhu').ordinal).toBe(1);
    expect(extractOrdinal('Milk Bikis pathu')).toEqual({ text: 'Milk Bikis pathu', ordinal: null });
    expect(extractOrdinal('one Milk Bikis').ordinal).toBeNull();
  });

  it('genericFits', () => {
    const cat = shopCatalogue();
    expect(genericFits('milk', cat)?.map((c) => c.shop_product_id).sort()).toEqual(['sp-aavin', 'sp-bikis', 'sp-dairymilk', 'sp-gold', 'sp-taaza']);
    expect(genericFits('amul milk', cat)?.map((c) => c.shop_product_id)).toEqual(['sp-taaza', 'sp-gold']);
    expect(genericFits('aavin milk', cat)).toBeNull();
    expect(genericFits('amul gold milk', cat)).toBeNull();
    expect(genericFits('gold milk', cat)).toBeNull();
    expect(genericFits('parle g', cat)).toBeNull(); // two packs of one product
  });
});
