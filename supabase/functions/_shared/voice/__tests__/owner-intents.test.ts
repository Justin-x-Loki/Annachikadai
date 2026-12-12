// Round 3 stage 3: pickup_order, mark_paid, owner query_stock, receive_stock, briefing.
// Contracts, validation, echo strings and the pipeline (zero LLM calls for every phrase here).
import { beforeEach, describe, expect, it } from 'vitest';

import { CUSTOMER_INTENTS, IntentSchema, OWNER_INTENTS, type Intent } from '../../contracts/intents.ts';
import type { Language } from '../../contracts/types.ts';
import { VoiceRequestSchema, VoiceResponseSchema, type VoiceContext, type VoiceMode, type VoiceRequest } from '../../contracts/voice.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { buildEcho, clarifyText, formatStockQty } from '../echo-text.ts';
import { runPipeline, type PipelineResult } from '../pipeline.ts';
import { systemPrompt } from '../prompt.ts';
import { toolsFor } from '../tools.ts';
import type { ProposedCall } from '../types.ts';
import { MAX_RECEIVE_QTY, validateCalls } from '../validate.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID, type FetchMock } from './fake-backend.ts';
import { build, byId } from './helpers.ts';

const call = (name: string, args: unknown): ProposedCall => ({ name, args, parsed: true });
const ctx = (over: Partial<VoiceContext> = {}): VoiceContext => ({ open_bills: [], ...over });

function intentsFor(mode: VoiceMode, text: string, calls: ProposedCall[] = [], language: Language = 'en'): Intent[] {
  const built = build(text);
  const segments = mode === 'owner' ? built.segments : built.segments.flatMap((s) => (s.type === 'item' ? [{ ...s, role: undefined }] : []));
  return validateCalls({ mode, calls, segments, context: ctx(), language, fallbackOptions: built.fallbackOptions }).intents.map((p) => p.intent);
}

describe('contracts: new intents, old ones unchanged', () => {
  it('parses every new intent', () => {
    const fresh: Intent[] = [
      { type: 'pickup_order', order_code: '4821' },
      { type: 'mark_paid', mode: 'upi' },
      { type: 'mark_paid', mode: 'cash', mode_inferred: true },
      { type: 'mark_paid', mode: 'credit' },
      { type: 'query_stock', shop_product_ids: ['a', 'b'], shop_product_id: 'a' },
      { type: 'receive_stock', items: [{ shop_product_id: 'a', qty: 10 }] },
      { type: 'briefing', action: 'play' },
      { type: 'briefing', action: 'stop' },
      { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: '', then: 'receive_stock', qty: 10 },
      { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: '', then: 'query_stock' },
    ];
    for (const i of fresh) expect(IntentSchema.parse(i)).toEqual(i);
  });

  it('rejects malformed new intents', () => {
    for (const bad of [
      { type: 'pickup_order', order_code: '482' },
      { type: 'pickup_order', order_code: 4821 },
      { type: 'mark_paid', mode: 'bitcoin' },
      { type: 'mark_paid' },
      { type: 'receive_stock', items: [] },
      { type: 'receive_stock', items: [{ shop_product_id: 'a', qty: 0 }] },
      { type: 'briefing', action: 'pause' },
    ]) {
      expect(IntentSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('still parses every pre-existing intent shape exactly as before', () => {
    const old: Intent[] = [
      { type: 'switch_bill', bill_no: 2 },
      { type: 'add_items', items: [{ shop_product_id: 'a', qty: 1, unit: 'pcs', spoken: 'x', confidence: 0.9 }] },
      { type: 'remove_item', target: 'last' },
      { type: 'set_qty', shop_product_id: 'a', qty: 3 },
      { type: 'close_bill' },
      { type: 'cancel_bill', bill_no: 1 },
      { type: 'mark_order_ready', order_code: '4821' },
      { type: 'query_stock', shop_product_ids: ['a'] },
      { type: 'place_order' },
      { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: 's', then: 'add_items' },
      { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: 's', then: 'set_qty', qty: 2, bill_no: 1 },
    ];
    for (const i of old) expect(IntentSchema.parse(i)).toEqual(i);
  });

  it('owner gets the new tools; the customer tool list is unchanged', () => {
    expect([...OWNER_INTENTS]).toEqual([
      'switch_bill', 'add_items', 'remove_item', 'set_qty', 'close_bill', 'cancel_bill', 'mark_order_ready',
      'pickup_order', 'mark_paid', 'query_stock', 'receive_stock', 'briefing', 'ask_clarification',
      'set_price', 'add_product', 'navigate', 'query_expiring',
    ]);
    expect([...CUSTOMER_INTENTS]).toEqual(['add_items', 'remove_item', 'set_qty', 'query_stock', 'place_order', 'ask_clarification']);
    const params = (name: string) =>
      toolsFor('owner').find((t) => t.function.name === name)?.function.parameters as { properties: Record<string, { enum?: string[]; pattern?: string }>; required?: string[] };
    expect(params('mark_paid').properties.mode?.enum).toEqual(['upi', 'cash', 'credit']);
    expect(Object.keys(params('mark_paid').properties)).toEqual(['mode']); // mode_inferred is server-only
    expect(params('pickup_order').properties.order_code?.pattern).toBe('^\\d{4}$');
    expect(Object.keys(params('query_stock').properties)).toEqual(['shop_product_ids']); // shop_product_id is server-only
    expect(params('receive_stock').required).toEqual(['items']);
    expect(params('briefing').properties.action?.enum).toEqual(['play', 'stop']);
  });

  it('the owner prompt carries an example for every new intent, including spaced digits', () => {
    const p = systemPrompt('owner');
    for (const needle of ['pickup_order', 'mark_paid', 'query_stock', 'receive_stock', 'briefing', 'order 4 8 2 1 ready', 'bill 4821', 'UPI vandhachu', 'evlo irukku', 'maal aaya', 'inniku enna']) {
      expect(p, needle).toContain(needle);
    }
    expect(systemPrompt('customer')).not.toContain('receive_stock');
  });
});

describe('validate: commands become intents (owner only)', () => {
  it.each([
    ['4821 pickup', { type: 'pickup_order', order_code: '4821' }],
    ['pickup 4821', { type: 'pickup_order', order_code: '4821' }],
    ['bill 4821', { type: 'pickup_order', order_code: '4821' }],
    ['order 4821 kudunga', { type: 'pickup_order', order_code: '4821' }],
    ['order 4821 de do', { type: 'pickup_order', order_code: '4821' }],
    ['order 4 8 2 1 redy', { type: 'mark_order_ready', order_code: '4821' }],
    ['order 4821 ready pannu', { type: 'mark_order_ready', order_code: '4821' }],
    ['order 4821 ready karo', { type: 'mark_order_ready', order_code: '4821' }],
    ['cash', { type: 'mark_paid', mode: 'cash' }],
    ['UPI', { type: 'mark_paid', mode: 'upi' }],
    ['UPI vandhachu', { type: 'mark_paid', mode: 'upi' }],
    ['paid', { type: 'mark_paid', mode: 'upi', mode_inferred: true }],
    ['credit', { type: 'mark_paid', mode: 'credit' }],
    ['kadan', { type: 'mark_paid', mode: 'credit' }],
    ['udhaar', { type: 'mark_paid', mode: 'credit' }],
    ['briefing', { type: 'briefing', action: 'play' }],
    ['inniku enna', { type: 'briefing', action: 'play' }],
    ['aaj ka hisaab', { type: 'briefing', action: 'play' }],
    ['stop', { type: 'briefing', action: 'stop' }],
    ['chup', { type: 'briefing', action: 'stop' }],
  ] as const)('"%s"', (text, intent) => {
    expect(intentsFor('owner', text)).toEqual([intent]);
  });

  it('keeps spoken order across the whole hands-free loop', () => {
    expect(intentsFor('owner', '4821 pickup, Bill 1 close, cash')).toEqual([
      { type: 'pickup_order', order_code: '4821' },
      { type: 'close_bill', bill_no: 1 },
      { type: 'mark_paid', mode: 'cash' },
    ]);
  });

  it('customers get none of them', () => {
    for (const text of ['4821 pickup', 'cash', 'briefing', 'stop']) {
      expect(intentsFor('customer', text).map((i) => i.type), text).toEqual(['ask_clarification']);
    }
  });

  it('does not double-emit when the LLM repeats a deterministic command', () => {
    const out = intentsFor('owner', '4821 pickup, cash', [call('pickup_order', { order_code: '4821' }), call('mark_paid', { mode: 'upi' })]);
    expect(out).toEqual([{ type: 'pickup_order', order_code: '4821' }, { type: 'mark_paid', mode: 'cash' }]);
  });

  it('validates the LLM versions too', () => {
    expect(intentsFor('owner', 'Surf', [call('pickup_order', { order_code: '4821' })])).toEqual([{ type: 'pickup_order', order_code: '4821' }]);
    expect(intentsFor('owner', 'Surf', [call('mark_paid', { mode: 'credit' })])).toEqual([{ type: 'mark_paid', mode: 'credit' }]);
    expect(intentsFor('owner', 'Surf', [call('briefing', { action: 'play' })])).toEqual([{ type: 'briefing', action: 'play' }]);
    expect(intentsFor('owner', 'Surf', [call('pickup_order', { order_code: 'abcd' })]).map((i) => i.type)).toEqual(['ask_clarification']);
    expect(intentsFor('owner', 'Surf', [call('mark_paid', { mode: 'bitcoin' })]).map((i) => i.type)).toEqual(['ask_clarification']);
  });
});

describe('validate: owner query_stock', () => {
  it.each(['Surf evlo irukku?', 'Surf kitna bacha?', 'how many Surf'])('"%s": both packs that tie, primary first', (text) => {
    expect(intentsFor('owner', text)).toEqual([
      { type: 'query_stock', shop_product_ids: ['sp-surf500', 'sp-surf1000'], shop_product_id: 'sp-surf500' },
    ]);
  });

  it('a locked match asks about exactly one product', () => {
    expect(intentsFor('owner', 'chhota Surf evlo irukku')).toEqual([{ type: 'query_stock', shop_product_ids: ['sp-surf500'], shop_product_id: 'sp-surf500' }]);
    expect(intentsFor('owner', 'sakkarai kitna bacha hai')).toEqual([{ type: 'query_stock', shop_product_ids: ['sp-sugar'], shop_product_id: 'sp-sugar' }]);
  });

  it('never adds the product to a bill', () => {
    expect(intentsFor('owner', 'Bill 1, Maggi evlo irukku').map((i) => i.type)).toEqual(['switch_bill', 'query_stock']);
  });

  it('an unknown product becomes a clarification whose chip asks again', () => {
    const out = intentsFor('owner', 'blorpzxq evlo irukku', [], 'ta');
    expect(out).toHaveLength(1);
    const c = out[0];
    if (c?.type !== 'ask_clarification') throw new Error('expected a clarification');
    expect(c.then).toBe('query_stock');
    expect(c.question).toBe(clarifyText('ta', 'repeat'));
    expect(c.options.length).toBeGreaterThanOrEqual(2);
  });

  it('an LLM query_stock in owner mode gets shop_product_id; in customer mode it does not', () => {
    const owner = intentsFor('owner', 'Surf balance sollu', [call('query_stock', { shop_product_ids: ['sp-surf1000', 'sp-ghost'] })]);
    expect(owner).toEqual([{ type: 'query_stock', shop_product_ids: ['sp-surf1000'], shop_product_id: 'sp-surf1000' }]);
    const customer = intentsFor('customer', 'Surf irukka', [call('query_stock', { shop_product_ids: ['sp-surf1000'] })]);
    expect(customer).toEqual([{ type: 'query_stock', shop_product_ids: ['sp-surf1000'] }]);
  });
});

describe('validate: receive_stock', () => {
  it('"stock vandhachu 5 Maggi" / "10 Maggi aaya" / "maal aaya, pathu Maggi"', () => {
    expect(intentsFor('owner', 'stock vandhachu 5 Maggi')).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 5 }] }]);
    expect(intentsFor('owner', '10 Maggi aaya')).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10 }] }]);
    expect(intentsFor('owner', 'maal aaya, pathu Maggi')).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10 }] }]);
  });

  it('groups a run of received items into one intent, in kg for loose goods, and merges repeats', () => {
    expect(intentsFor('owner', 'maal aaya, pathu chhota Surf, anju Maggi, 50 kilo sakkarai, 3 Maggi')).toEqual([
      {
        type: 'receive_stock',
        items: [
          { shop_product_id: 'sp-surf500', qty: 10 },
          { shop_product_id: 'sp-maggi', qty: 8 },
          { shop_product_id: 'sp-sugar', qty: 50 },
        ],
      },
    ]);
  });

  it('an ambiguous product ("pathu Surf": 500 g or 1 kg?) asks, and the chip finishes the receipt', () => {
    for (const text of ['maal aaya, pathu Surf', '10 Surf aaya', 'stock vandhachu 10 Surf']) {
      const out = intentsFor('owner', text);
      expect(out, text).toHaveLength(1);
      const c = out[0];
      if (c?.type !== 'ask_clarification') throw new Error(`expected a clarification for ${text}`);
      expect(c.then).toBe('receive_stock');
      expect(c.qty).toBe(10);
      expect(c.options.map((o) => o.shop_product_id)).toEqual(expect.arrayContaining(['sp-surf500', 'sp-surf1000']));
      expect(c.question).toBe(clarifyText('en', 'which'));
    }
  });

  it('never writes stock without a spoken, plausible quantity', () => {
    const none = intentsFor('owner', 'Maggi aaya')[0];
    if (none?.type !== 'ask_clarification') throw new Error('expected a clarification');
    // Reliability fix 4: "How many came in?" about that item (was "How many? Please say the quantity again.").
    expect(none).toMatchObject({ then: 'receive_stock', question: clarifyText('en', 'scan_qty') });
    expect(none.options[0]?.shop_product_id).toBe('sp-maggi');
    expect(none.qty).toBeUndefined();

    const code = intentsFor('owner', '4821 Maggi aaya')[0];
    if (code?.type !== 'ask_clarification') throw new Error('expected a clarification');
    expect(code).toMatchObject({ then: 'receive_stock', question: clarifyText('en', 'quantity') });
    expect(code.qty).toBeUndefined();

    // A receipt may be larger than any sale.
    expect(MAX_RECEIVE_QTY).toBe(1000);
    expect(intentsFor('owner', '500 Maggi aaya')).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 500 }] }]);
  });

  it('goes back to billing after a bill command', () => {
    const out = intentsFor('owner', 'maal aaya, pathu Maggi, Bill 1, oru Maggi', [
      call('add_items', { items: [{ shop_product_id: 'sp-maggi', qty: 1, unit: 'pcs', spoken: 'Maggi', confidence: 0.95 }] }),
    ]);
    expect(out.map((i) => i.type)).toEqual(['receive_stock', 'switch_bill', 'add_items']);
  });

  it('validates an LLM receive_stock: known ids and sane quantities only, never a digest guess', () => {
    const ok = intentsFor('owner', 'Maggi vaangirukken', [call('receive_stock', { items: [{ shop_product_id: 'sp-maggi', qty: 12 }] })]);
    expect(ok).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 12 }] }]);
    for (const items of [[{ shop_product_id: 'sp-ghost', qty: 5 }], [{ shop_product_id: 'sp-maggi', qty: 5000 }], [{ shop_product_id: 'sp-parle55', qty: 5 }], []]) {
      const out = intentsFor('owner', 'Maggi vaangirukken', [call('receive_stock', { items })]);
      expect(out.map((i) => i.type), JSON.stringify(items)).toEqual(['ask_clarification']);
      expect(out[0]?.type === 'ask_clarification' && out[0].then).toBe('receive_stock');
    }
  });

  it('customers cannot receive stock: the phrase is just an item for them', () => {
    const out = intentsFor('customer', '10 Maggi aaya', [call('add_items', { items: [{ shop_product_id: 'sp-maggi', qty: 10, unit: 'pcs', spoken: 'Maggi', confidence: 0.9 }] })]);
    expect(out.map((i) => i.type)).toEqual(['add_items']);
  });
});

describe('echo strings (ta / hi / en)', () => {
  const echo = (language: Language, intents: Intent[], stockCounts: Parameters<typeof buildEcho>[0]['stockCounts'] = []) =>
    buildEcho({ mode: 'owner', language, intents, byId, context: ctx(), stockCounts });
  const count = (id: string, stock: number) => {
    const item = byId.get(id);
    if (!item) throw new Error(id);
    return { shop_product_id: id, name: id === 'sp-sugar' ? 'Sugar (loose)' : 'Surf Excel 500 g', stock, unit: item.is_loose ? item.unit : ('pcs' as const), reorder_level: 5, stock_band: 'in_stock' as const };
  };

  it('pickup_order', () => {
    const i: Intent[] = [{ type: 'pickup_order', order_code: '4821' }];
    expect(echo('en', i)).toBe('Order 4821 pickup');
    expect(echo('ta', i)).toBe('ஆர்டர் 4821 பிக்கப்');
    expect(echo('hi', i)).toBe('ऑर्डर 4821 पिकअप');
  });

  it('mark_paid, per mode', () => {
    const paid = (mode: 'upi' | 'cash' | 'credit'): Intent[] => [{ type: 'mark_paid', mode }];
    expect(['upi', 'cash', 'credit'].map((m) => echo('en', paid(m as 'upi')))).toEqual(['Paid by UPI', 'Paid in cash', 'Put on credit']);
    expect(['upi', 'cash', 'credit'].map((m) => echo('ta', paid(m as 'upi')))).toEqual(['யூபிஐ பணம் வந்தாச்சு', 'கேஷ் வாங்கியாச்சு', 'கடன் கணக்கில் எழுதியாச்சு']);
    expect(['upi', 'cash', 'credit'].map((m) => echo('hi', paid(m as 'upi')))).toEqual(['यूपीआई से भुगतान मिला', 'नकद भुगतान मिला', 'उधार में लिखा']);
  });

  it('owner query_stock speaks the exact count, with the unit for loose goods', () => {
    const q: Intent[] = [{ type: 'query_stock', shop_product_ids: ['sp-surf500', 'sp-sugar'], shop_product_id: 'sp-surf500' }];
    const counts = [count('sp-surf500', 12), count('sp-sugar', 40.5)];
    expect(echo('en', q, counts)).toBe('Surf Excel 500 g: 12 left. Sugar (loose): 40.5 kg left');
    expect(echo('ta', q, counts)).toBe('Surf Excel 500 g: 12 இருக்கு. Sugar (loose): 40.5 kg இருக்கு');
    expect(echo('hi', q, counts)).toBe('Surf Excel 500 g: 12 बचा है. Sugar (loose): 40.5 kg बचा है');
    const none = [count('sp-surf500', 0)];
    expect(echo('en', q, none)).toBe('Surf Excel 500 g: out of stock');
    expect(echo('ta', q, none)).toBe('Surf Excel 500 g: ஸ்டாக் இல்லை');
    expect(echo('hi', q, none)).toBe('Surf Excel 500 g: स्टॉक खत्म है');
    expect(formatStockQty(12, 'pcs')).toBe('12');
    expect(formatStockQty(2.456, 'l')).toBe('2.46 l');
  });

  it('receive_stock', () => {
    const r: Intent[] = [{ type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 10 }, { shop_product_id: 'sp-sugar', qty: 50 }] }];
    expect(echo('en', r)).toBe('Stock in: 10 × Surf Excel 500 g, 50 kg Sugar (loose)');
    expect(echo('ta', r)).toBe('ஸ்டாக் வரவு: 10 × Surf Excel 500 g, 50 kg Sugar (loose)');
    expect(echo('hi', r)).toBe('स्टॉक आया: 10 × Surf Excel 500 g, 50 kg Sugar (loose)');
  });

  it('briefing play / stop', () => {
    const play: Intent[] = [{ type: 'briefing', action: 'play' }];
    const stop: Intent[] = [{ type: 'briefing', action: 'stop' }];
    expect([echo('en', play), echo('ta', play), echo('hi', play)]).toEqual(["Today's briefing", 'இன்றைய நிலவரம்', 'आज का हिसाब']);
    expect([echo('en', stop), echo('ta', stop), echo('hi', stop)]).toEqual(['Briefing stopped', 'நிறுத்திட்டேன்', 'रोक दिया']);
  });

  it('close then pay reads as one line', () => {
    const context = ctx({ active_bill: 1, open_bills: [1], bill_lines: [{ bill_no: 1, lines: [{ shop_product_id: 'sp-sugar', name: 'Sugar', qty: 2 }] }] });
    const text = buildEcho({ mode: 'owner', language: 'en', byId, context, intents: [{ type: 'close_bill', bill_no: 1 }, { type: 'mark_paid', mode: 'cash' }] });
    expect(text).toBe('Bill 1 closed, ₹88. Paid in cash');
  });
});

describe('pipeline: new intents need no LLM', () => {
  beforeEach(() => clearCatalogueCache());

  async function run(req: Partial<VoiceRequest> & { text: string }, mock: FetchMock, role: 'owner' | 'customer' = 'owner'): Promise<PipelineResult> {
    const request = VoiceRequestSchema.parse({ mode: role, shop_id: SHOP_ID, language_hint: 'en', ...req });
    const result = await runPipeline({
      client: fakeClient({ role }).client,
      userId: USER_ID,
      request,
      env: { sarvamApiKey: 's', openrouterApiKey: 'o', llmModels: ['anthropic/claude-haiku-5.5'], fetchImpl: mock.fetchImpl },
    });
    expect(VoiceResponseSchema.safeParse(result.response).success).toBe(true);
    return result;
  }

  it('"Surf evlo irukku?" answers with the exact count of each pack', async () => {
    const mock = fetchMock();
    const { response } = await run({ text: 'Surf evlo irukku?' }, mock);
    expect(mock.llmCalls()).toBe(0);
    expect(response.fast_path).toBe(true);
    expect(response.intents).toEqual([{ type: 'query_stock', shop_product_ids: ['sp-surf500', 'sp-surf1000'], shop_product_id: 'sp-surf500' }]);
    expect(response.resolved).toEqual({
      stock_answers: [],
      stock_counts: [
        { shop_product_id: 'sp-surf500', name: 'Surf Excel 500 g', stock: 12, unit: 'pcs', reorder_level: 5, stock_band: 'in_stock' },
        { shop_product_id: 'sp-surf1000', name: 'Surf Excel 1 kg', stock: 6, unit: 'pcs', reorder_level: 5, stock_band: 'in_stock' },
      ],
    });
    expect(response.echo_text).toBe('Surf Excel 500 g: 12 left. Surf Excel 1 kg: 6 left');
  });

  it('"Surf kitna bacha?" and "how many Surf" give the same answer; loose goods answer in kg', async () => {
    for (const text of ['Surf kitna bacha?', 'how many Surf']) {
      clearCatalogueCache();
      const { response } = await run({ text }, fetchMock());
      expect(response.resolved?.stock_counts?.map((c) => c.stock), text).toEqual([12, 6]);
    }
    clearCatalogueCache();
    const sugar = await run({ text: 'sakkarai evlo irukku', language_hint: 'ta' }, fetchMock());
    expect(sugar.response.resolved?.stock_counts).toEqual([
      { shop_product_id: 'sp-sugar', name: 'Sugar (loose)', stock: 40, unit: 'kg', reorder_level: 5, stock_band: 'in_stock' },
    ]);
    expect(sugar.response.echo_text).toBe('Sugar (loose): 40 kg இருக்கு');
  });

  it('never gives a customer the exact count', async () => {
    const mock = fetchMock({ llm: () => [{ name: 'query_stock', args: { shop_product_ids: ['sp-surf500'] } }] });
    const { response } = await run({ text: 'Surf evlo irukku?' }, mock, 'customer');
    expect(mock.llmCalls()).toBe(1);
    expect(response.resolved?.stock_counts).toBeUndefined();
    expect(response.resolved?.stock_answers.map((a) => a.stock_band)).toEqual(['in_stock']);
    expect(JSON.stringify(response)).not.toContain('"stock":');
    expect(response.intents).toEqual([{ type: 'query_stock', shop_product_ids: ['sp-surf500'] }]);
  });

  it('"maal aaya, pathu chhota Surf" receives stock without the LLM', async () => {
    const mock = fetchMock();
    const { response } = await run({ text: 'maal aaya, pathu chhota Surf' }, mock);
    expect(mock.llmCalls()).toBe(0);
    expect(response.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 10 }] }]);
    expect(response.echo_text).toBe('Stock in: 10 × Surf Excel 500 g');
  });

  it('the hands-free loop: ready (spaced digits), pickup, close, pay, briefing: zero LLM calls', async () => {
    const context = { active_bill: 1, open_bills: [1], bill_lines: [{ bill_no: 1, lines: [{ shop_product_id: 'sp-sugar', name: 'Sugar', qty: 2 }] }] };
    const steps: [string, Intent[], string][] = [
      ['order 4 8 2 1 ready', [{ type: 'mark_order_ready', order_code: '4821' }], 'Order 4821 ready'],
      ['4821 pickup', [{ type: 'pickup_order', order_code: '4821' }], 'Order 4821 pickup'],
      ['Bill 1 close', [{ type: 'close_bill', bill_no: 1 }], 'Bill 1 closed, ₹88'],
      ['UPI vandhachu', [{ type: 'mark_paid', mode: 'upi' }], 'Paid by UPI'],
      ['briefing', [{ type: 'briefing', action: 'play' }], "Today's briefing"],
      ['chup', [{ type: 'briefing', action: 'stop' }], 'Briefing stopped'],
    ];
    for (const [text, intents, echoText] of steps) {
      clearCatalogueCache();
      const mock = fetchMock();
      const { response } = await run({ text, context }, mock);
      expect(mock.llmCalls(), text).toBe(0);
      expect(response.intents, text).toEqual(intents);
      expect(response.echo_text, text).toBe(echoText);
    }
  });
});
