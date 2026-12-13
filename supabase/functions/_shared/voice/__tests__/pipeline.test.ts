import { beforeEach, describe, expect, it } from 'vitest';

import { VoiceRequestSchema, VoiceResponseSchema, type VoiceRequest } from '../../contracts/voice.ts';
import type { CatalogueItem } from '../../contracts/types.ts';
import { makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { clarifyText } from '../echo-text.ts';
import { CONTEXT_WORDS, fastPathCalls, hasContextWord } from '../fastpath.ts';
import { runPipeline, type PipelineResult } from '../pipeline.ts';
import { COMMAND_KEYTERMS, HERO_KEYTERMS, MAX_KEYTERMS, STT_TIMEOUT_MS, buildKeyterms } from '../stt.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID, userMessage, type FetchMock } from './fake-backend.ts';
import { segmentsFor } from './helpers.ts';

beforeEach(() => clearCatalogueCache());

async function run(
  req: Partial<VoiceRequest> & ({ text: string } | { audio_base64: string }),
  mock: FetchMock,
  backend = fakeClient(),
): Promise<PipelineResult> {
  const request = VoiceRequestSchema.parse({ mode: 'owner', shop_id: SHOP_ID, ...req });
  const result = await runPipeline({
    client: backend.client,
    userId: USER_ID,
    request,
    env: { sarvamApiKey: 's', openrouterApiKey: 'o', llmModels: ['anthropic/claude-haiku-5.5', 'google/gemini-3.8-flash'], fetchImpl: mock.fetchImpl },
  });
  // Whatever the pipeline returns must satisfy the response contract.
  expect(VoiceResponseSchema.safeParse(result.response).success).toBe(true);
  return result;
}

describe('pipeline: pre-normaliser', () => {
  it('keeps the raw transcript for display and telemetry, and segments the normalised one', async () => {
    const mock = fetchMock({ llm: () => [{ name: 'add_items', args: { items: [{ shop_product_id: 'sp-surf500', qty: 1, unit: 'pcs', spoken: 'chhota Surf', confidence: 0.93 }] } }] });
    const { response, event, debug } = await run({ text: 'Bill to chhota Surf' }, mock);
    expect(response.transcript).toBe('Bill to chhota Surf');
    expect(response.normalised_transcript).toBe('Bill 2 chhota Surf');
    expect(event.transcript).toBe('Bill to chhota Surf');
    expect(debug.normalised_transcript).toBe('Bill 2 chhota Surf');
    expect(debug.prenormalise).toEqual(['bill_homophone']);
    expect(response.intents[0]).toEqual({ type: 'switch_bill', bill_no: 2 });
    expect(response.intents.map((i) => i.type)).toContain('add_items');
  });

  it('omits normalised_transcript when nothing changed', async () => {
    const { response } = await run({ text: 'Bill 2 close' }, fetchMock());
    expect(response.normalised_transcript).toBeUndefined();
    expect(response.intents).toEqual([{ type: 'close_bill', bill_no: 2 }]);
  });

  it('handles a native-script transcript end to end ("बिल 2 बंद करो")', async () => {
    const mock = fetchMock();
    const { response } = await run({ text: 'बिल 2 बंद करो' }, mock);
    expect(response.intents).toEqual([{ type: 'close_bill', bill_no: 2 }]);
    expect(response.transcript).toBe('बिल 2 बंद करो');
    expect(mock.llmCalls()).toBe(0);
  });
});

describe('pipeline: adversarial order codes (review)', () => {
  it('"Bill 2, 4 8 2 1 pickup": switches and picks up, no LLM, no stray item', async () => {
    const mock = fetchMock();
    const { response } = await run({ text: 'Bill 2, 4 8 2 1 pickup' }, mock);
    expect(mock.llmCalls()).toBe(0);
    expect(response.intents).toEqual([
      { type: 'switch_bill', bill_no: 2 },
      { type: 'pickup_order', order_code: '4821' },
    ]);
  });

  it('"Bill 1 order 2 Maggi" never becomes an order code or a pickup', async () => {
    const { response } = await run({ text: 'Bill 1 order 2 Maggi' }, fetchMock());
    expect(response.intents.some((i) => i.type === 'pickup_order' || i.type === 'mark_order_ready')).toBe(false);
  });
});

describe('pipeline: LLM rescue path', () => {
  it('"urpalage": sends the catalogue digest, accepts the digest pick as a "?" line', async () => {
    const mock = fetchMock({
      llm: () => [{ name: 'add_items', args: { items: [{ shop_product_id: 'sp-parle55', qty: 1, unit: 'pcs', spoken: 'urpalage', confidence: 0.9 }] } }],
    });
    const { response, debug } = await run({ text: 'urpalage' }, mock);
    expect(mock.llmCalls()).toBe(1);
    const user = userMessage(mock.llmBodies[0] as FetchMock['llmBodies'][number]);
    expect(user).toContain('WEAK');
    expect(user).toContain('CATALOGUE DIGEST (id | name)');
    expect(user).toContain('sp-parle55 | Parle-G 55 g');
    expect(user).toContain('sp-sugar | Sugar (loose)');
    expect(debug.rescue).toBe(true);
    const add = response.intents[0];
    expect(add?.type).toBe('add_items');
    if (add?.type !== 'add_items') return;
    expect(add.items).toEqual([{ shop_product_id: 'sp-parle55', qty: 1, unit: 'pcs', spoken: 'urpalage', confidence: 0.7 }]);
    expect((add.alternatives?.['sp-parle55'] ?? []).length).toBeGreaterThanOrEqual(1);
  });

  it('sends no digest when every segment has a decent candidate', async () => {
    const mock = fetchMock({ llm: () => [{ name: 'add_items', args: { items: [{ shop_product_id: 'sp-surf500', qty: 1, unit: 'pcs', spoken: 'Surf', confidence: 0.6 }] } }] });
    const { debug } = await run({ text: 'Surf' }, mock);
    expect(userMessage(mock.llmBodies[0] as FetchMock['llmBodies'][number])).not.toContain('CATALOGUE DIGEST');
    expect(debug.rescue).toBe(false);
  });

  it('marks only the weak segment, and the system prompt carries the decode-by-sound rule', async () => {
    const mock = fetchMock({ llm: () => [] });
    await run({ text: 'rendu kilo sakkarai, urpalage' }, mock);
    const body = mock.llmBodies[0] as FetchMock['llmBodies'][number];
    const user = userMessage(body);
    expect(user.match(/WEAK: candidates/g)).toHaveLength(1);
    expect(user.indexOf('WEAK: candidates')).toBeGreaterThan(user.indexOf('ITEM "urpalage"'));
    const system = JSON.stringify(body.messages[0]);
    expect(system).toContain('speech recognition');
    expect(system).toContain('urpalage');
    expect(system).toContain('Bill to');
    expect(system).toContain('Decode by sound');
  });

  it('a bare "4821" never reaches the LLM and comes back as a fixed-text clarification', async () => {
    const mock = fetchMock();
    const { response } = await run({ text: '4821', language_hint: 'ta' }, mock);
    expect(mock.llmCalls()).toBe(0);
    expect(response.intents).toHaveLength(1);
    const c = response.intents[0];
    expect(c?.type).toBe('ask_clarification');
    if (c?.type !== 'ask_clarification') return;
    expect(c.question).toBe(clarifyText('ta', 'repeat'));
    expect(c.options.length).toBeGreaterThanOrEqual(2);
    expect(response.echo_text).toBe(clarifyText('ta', 'repeat'));
  });

  it('an LLM clarification with free text comes back with the fixed string and two or more chips', async () => {
    const mock = fetchMock({
      llm: () => [{ name: 'ask_clarification', args: { question: 'enna porul? Sariyaana item sollunga', options: [], spoken_phrase: 'urpalage', then: 'add_items' } }],
    });
    const { response } = await run({ text: 'urpalage', language_hint: 'hi' }, mock);
    const c = response.intents[0];
    if (c?.type !== 'ask_clarification') throw new Error('expected a clarification');
    expect(c.question).toBe(clarifyText('hi', 'repeat'));
    expect(c.options.length).toBeGreaterThanOrEqual(2);
  });
});

describe('speech-to-text: keyterms and timeout', () => {
  it('orders keyterms: commands, hero products, then brands; no duplicates; at most 50', () => {
    const terms = buildKeyterms(['Tata', 'Fortune', 'Aavin', 'surf excel', '']);
    expect(terms.slice(0, 6)).toEqual(['Bill', 'close', 'cancel', 'ready', 'pickup', 'order']);
    expect(terms.slice(6, 10)).toEqual(['Parle-G', 'Surf Excel', 'Fortune', 'Maggi']);
    expect(terms.slice(10)).toEqual(['Tata', 'Aavin']);
    expect([...COMMAND_KEYTERMS, ...HERO_KEYTERMS]).toHaveLength(10);
    const many = buildKeyterms(Array.from({ length: 80 }, (_, i) => `Brand ${i}`));
    expect(many).toHaveLength(MAX_KEYTERMS);
    expect(buildKeyterms(['x'.repeat(65)])).toHaveLength(10); // over 64 characters: dropped
    expect(STT_TIMEOUT_MS).toBe(6_000);
  });

  it('sends the command and hero keyterms on a cold isolate, and adds brands once warm', async () => {
    const backend = fakeClient();
    const mock = fetchMock({ transcript: 'Bill 2 close' });
    const cold = await run({ audio_base64: 'AAAA' }, mock, backend);
    expect(cold.debug.cold_catalogue).toBe(true);
    const coldTerms = JSON.parse(String((mock.sttForms[0] as FormData).get('keyterms'))) as string[];
    expect(coldTerms).toEqual(buildKeyterms());
    expect(cold.response.intents).toEqual([{ type: 'close_bill', bill_no: 2 }]);
    expect(cold.response.timings.stt_ms).toBeGreaterThanOrEqual(0);

    const warm = await run({ audio_base64: 'AAAA' }, mock, backend);
    expect(warm.debug.cold_catalogue).toBe(false);
    const warmTerms = JSON.parse(String((mock.sttForms[1] as FormData).get('keyterms'))) as string[];
    expect(warmTerms.slice(0, 10)).toEqual(buildKeyterms());
    expect(warmTerms).toEqual(expect.arrayContaining(['Tata', 'Aavin', 'Gold Winner']));
    expect(warmTerms.length).toBeLessThanOrEqual(MAX_KEYTERMS);
  });
});

// ---------------------------------------------------------------------------------------------
// Deterministic fast path (audit §4.6)
// ---------------------------------------------------------------------------------------------

/** The fixture catalogue plus the product the demo phrase names. No alias is added: the product name itself must lock. */
function demoCatalogue(): CatalogueItem[] {
  const riceBran: CatalogueItem = {
    shop_product_id: 'sp-ricebran',
    product_id: 'p-ricebran',
    name: 'Fortune Rice Bran Oil 1 L',
    brand: 'Fortune',
    category: 'Edible Oil',
    pack_size: 1,
    unit: 'l',
    is_loose: false,
    price_paise: 17800,
    mrp_paise: 17800,
    stock: 9,
    reorder_level: 3,
  };
  return [...makeCatalogue(), riceBran];
}

describe('pipeline: deterministic fast path', () => {
  const DEMO = 'Bill 1, rendu kilo sakkarai, Fortune rice bran oil one litre';

  it(`makes zero LLM calls for "${DEMO}"`, async () => {
    const mock = fetchMock();
    const { response, event } = await run({ text: DEMO, language_hint: 'en' }, mock, fakeClient({ catalogue: demoCatalogue() }));
    expect(mock.llmCalls()).toBe(0);
    expect(response.fast_path).toBe(true);
    expect(response.model).toBeNull();
    expect(response.intents).toEqual([
      { type: 'switch_bill', bill_no: 1 },
      {
        type: 'add_items',
        items: [
          { shop_product_id: 'sp-sugar', qty: 2, unit: 'kg', spoken: 'sakkarai', confidence: 0.95 },
          { shop_product_id: 'sp-ricebran', qty: 1, unit: 'pcs', spoken: 'fortune rice bran oil', confidence: 0.95 },
        ],
      },
    ]);
    // Same echo as the LLM path builds: 2 kg x Rs 44 + Rs 178.
    expect(response.echo_text).toBe('Bill 1, 2 items, ₹266');
    expect(event.fast_path).toBe(true);
    expect(event.model).toBeNull();
    expect(event.confidence).toBe(0.95);
  });

  it('gives exactly the response the LLM path gives for the same utterance', async () => {
    const backend = (): ReturnType<typeof fakeClient> => fakeClient({ catalogue: demoCatalogue() });
    const fast = await run({ text: DEMO, language_hint: 'en' }, fetchMock(), backend());
    clearCatalogueCache();
    // Force the LLM path with a context word the LLM ignores, then compare everything but timings and flags.
    const viaLlm = fetchMock({
      llm: () => [
        {
          name: 'add_items',
          args: {
            items: [
              { shop_product_id: 'sp-sugar', qty: 2, unit: 'kg', spoken: 'sakkarai', confidence: 0.95 },
              { shop_product_id: 'sp-ricebran', qty: 1, unit: 'pcs', spoken: 'fortune rice bran oil', confidence: 0.95 },
            ],
          },
        },
      ],
    });
    const slow = await run({ text: `${DEMO} karo`, language_hint: 'en' }, viaLlm, backend());
    expect(viaLlm.llmCalls()).toBe(1);
    expect(slow.response.fast_path).toBe(false);
    expect(slow.response.intents).toEqual(fast.response.intents);
    expect(slow.response.echo_text).toBe(fast.response.echo_text);
    expect(Object.keys(slow.response).sort()).toEqual(Object.keys(fast.response).sort());
  });

  it('"Surf hatao" takes the Surf line off without the LLM (live fix 1)', async () => {
    const context = { active_bill: 1, open_bills: [1], bill_lines: [{ bill_no: 1, lines: [{ shop_product_id: 'sp-surf500', name: 'Surf Excel 500 g', qty: 1 }] }] };
    const mock = fetchMock({ llm: () => [{ name: 'remove_item', args: { target: 'sp-surf500' } }] });
    const { response } = await run({ text: 'Surf hatao', context }, mock);
    expect(mock.llmCalls()).toBe(0);
    expect(response.fast_path).toBe(true);
    expect(response.intents).toEqual([{ type: 'remove_item', target: 'sp-surf500' }]);
  });

  it('keeps the sticky bill across several bills without the LLM', async () => {
    const mock = fetchMock();
    const { response } = await run({ text: 'Bill 1, rendu kilo sakkarai, Bill 2, chhota Surf, teen Maggi, Bill 1 close' }, mock);
    expect(mock.llmCalls()).toBe(0);
    expect(response.intents.map((i) => i.type)).toEqual(['switch_bill', 'add_items', 'switch_bill', 'add_items', 'close_bill']);
    const second = response.intents[3];
    expect(second?.type === 'add_items' && second.items.map((i) => [i.shop_product_id, i.qty])).toEqual([['sp-surf500', 1], ['sp-maggi', 3]]);
    expect(second?.type === 'add_items' && second.bill_no).toBeFalsy();
  });

  it('the same product on two bills lands on the right bills ("Bill 1, Maggi, Bill 2, Maggi")', async () => {
    const mock = fetchMock();
    const { response } = await run({ text: 'Bill 1, oru Maggi, Bill 2, rendu Maggi' }, mock);
    expect(mock.llmCalls()).toBe(0);
    expect(response.intents.map((i) => (i.type === 'add_items' ? `add x${i.items[0]?.qty}` : i.type === 'switch_bill' ? `bill ${i.bill_no}` : i.type))).toEqual([
      'bill 1', 'add x1', 'bill 2', 'add x2',
    ]);
  });

  it('still asks the LLM when any item is not locked at 0.9', async () => {
    for (const text of ['Surf', 'rendu kilo sakkarai, Surf', 'Fortune oil', 'urpalage', 'parleji']) {
      clearCatalogueCache();
      const mock = fetchMock({ llm: () => [] });
      const { response } = await run({ text }, mock);
      expect(mock.llmCalls(), text).toBe(1);
      expect(response.fast_path, text).toBe(false);
    }
  });

  it('still asks the LLM for every context-dependent word', async () => {
    // "hatao" / "remove" after an item are settled without it since live fix 1 (live-fixes.test.ts).
    for (const word of ['aakku', 'karo', 'last', 'illa', 'nahi', 'change']) {
      expect(CONTEXT_WORDS.has(word)).toBe(true);
      clearCatalogueCache();
      const mock = fetchMock({ llm: () => [] });
      await run({ text: `rendu kilo sakkarai ${word}` }, mock);
      expect(mock.llmCalls(), word).toBe(1);
    }
    expect(hasContextWord('Sakkarai moonu kilo AAKKU.')).toBe(true);
    expect(hasContextWord('lastic band')).toBe(false); // whole words only
  });

  it('never takes the fast path in customer mode (a question is not an order)', async () => {
    const mock = fetchMock({ llm: () => [{ name: 'query_stock', args: { shop_product_ids: ['sp-sugar'] } }] });
    const { response } = await run({ text: 'sakkarai irukka', mode: 'customer' }, mock, fakeClient({ role: 'customer' }));
    expect(mock.llmCalls()).toBe(1);
    expect(response.fast_path).toBe(false);
    expect(fastPathCalls('customer', 'rendu kilo sakkarai', segmentsFor('rendu kilo sakkarai'))).toBeNull();
  });

  it('a number that cannot be a quantity is asked about, and the locked items still go through without the LLM', async () => {
    const mock = fetchMock();
    const { response } = await run({ text: 'rendu kilo sakkarai, 4821 Maggi' }, mock);
    expect(mock.llmCalls()).toBe(0);
    expect(response.intents.map((i) => i.type)).toEqual(['add_items', 'ask_clarification']);
    expect(response.intents[0]?.type === 'add_items' && response.intents[0].items.map((i) => i.shop_product_id)).toEqual(['sp-sugar']);
  });

  it('records stt_ms, llm_ms and total_ms in the telemetry row on both paths', async () => {
    const fast = await run({ text: 'rendu kilo sakkarai' }, fetchMock());
    expect(fast.event.timings).toMatchObject({ stt_ms: 0, llm_ms: 0 });
    expect(typeof fast.event.timings.total_ms).toBe('number');
    expect(fast.event.latency_ms).toBe(fast.event.timings.total_ms);
    expect(fast.event).toMatchObject({ stt_ms: 0, llm_ms: 0, total_ms: fast.event.timings.total_ms, raw_transcript: fast.response.transcript });
    expect(fast.response.timings).toEqual(fast.event.timings);
    clearCatalogueCache();
    const audio = await run({ audio_base64: 'AAAA' }, fetchMock({ transcript: 'Surf', llm: () => [] }));
    for (const k of ['stt_ms', 'llm_ms', 'total_ms', 'match_ms', 'catalogue_ms'] as const) expect(typeof audio.event.timings[k]).toBe('number');
    expect(audio.event.fast_path).toBe(false);
  });
});
