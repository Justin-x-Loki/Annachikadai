// Round 4 stage 2: set_price, add_product, receive_stock with expiry, navigate, query_expiring.
// Every phrase from the brief, deterministic (no LLM), plus contracts, validation and echo strings.
import { beforeEach, describe, expect, it } from 'vitest';

import { IntentSchema, type Intent } from '../../contracts/intents.ts';
import type { Language } from '../../contracts/types.ts';
import { VoiceRequestSchema, VoiceResponseSchema, type VoiceContext, type VoiceRequest } from '../../contracts/voice.ts';
import { formatShortDate, indiaToday, parseSpokenDate } from '../../lang/dates.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { buildEcho } from '../echo-text.ts';
import { runPipeline } from '../pipeline.ts';
import { toolsFor } from '../tools.ts';
import type { ProposedCall } from '../types.ts';
import { validateCalls } from '../validate.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from './fake-backend.ts';
import { byId, catalogue } from './helpers.ts';
import { buildSegments } from '../segments.ts';
import { makeAliases } from '../../lang/__fixtures__/catalogue.ts';

const TODAY = '2026-12-10';
const aliases = makeAliases();
const shop = { catalogue, aliases, byId };
const call = (name: string, args: unknown): ProposedCall => ({ name, args, parsed: true });

function intents(text: string, context: Partial<VoiceContext> = {}, calls: ProposedCall[] = [], mode: 'owner' | 'customer' = 'owner'): Intent[] {
  const built = buildSegments(text, shop, { mode, today: TODAY });
  const segments = mode === 'owner' ? built.segments : built.segments.flatMap((s) => (s.type === 'item' ? [{ ...s, role: undefined }] : []));
  return validateCalls({
    mode,
    calls,
    segments,
    context: { open_bills: [], ...context },
    fallbackOptions: built.fallbackOptions,
    brands: ['Tata', 'Surf Excel', 'Parle', 'Maggi'],
  }).intents.map((p) => p.intent);
}

const echo = (list: Intent[], language: Language = 'en', extra: Partial<Parameters<typeof buildEcho>[0]> = {}): string =>
  buildEcho({ mode: 'owner', language, intents: list, byId, context: { open_bills: [] }, today: TODAY, ...extra });

describe('contracts', () => {
  it('parses every new intent and field', () => {
    const fresh: Intent[] = [
      { type: 'set_price', shop_product_id: 'a', price_paise: 6200 },
      { type: 'set_price', price_paise: 5000, applies_to: 'last_item' },
      { type: 'set_price', shop_product_id: 'a', price_paise: 6200, needs_confirm: true },
      { type: 'add_product', name: 'Tiger biscuit', price_paise: 500, qty: 20, needs_confirm: true },
      {
        type: 'add_product', name: 'Surf Excel', brand: 'Surf Excel', pack_size: 500, unit: 'g', is_loose: false, price_paise: null,
        mrp_paise: 11000, qty: 1, expiry: '2027-03-31', needs_confirm: true, alternatives: [{ shop_product_id: 'x', label: 'X' }], source: 'image',
      },
      { type: 'receive_stock', items: [{ shop_product_id: 'a', qty: 10, expiry: '2026-12-11' }, { shop_product_id: 'b', qty: 1, expiry: null }] },
      { type: 'navigate', screen: 'stock' },
      { type: 'query_expiring' },
      { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: '', then: 'set_price', price_paise: 6200 },
      { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: '', then: 'receive_stock', qty: 10, expiry: '2026-12-11' },
    ];
    for (const i of fresh) expect(IntentSchema.parse(i)).toEqual(i);
  });

  it('rejects bad new intents', () => {
    for (const bad of [
      { type: 'set_price', shop_product_id: 'a', price_paise: 50 }, // < ₹1
      { type: 'set_price', shop_product_id: 'a', price_paise: 62.5 },
      { type: 'set_price', shop_product_id: 'a', price_paise: 20_000_000 },
      { type: 'add_product', name: 'x', needs_confirm: false },
      // Scan to bill: name '' is now a valid contract value (the scan sheet's empty new-item card,
      // sent only to apps that send context.scan_target); the LLM tool still requires a name (below).
      { type: 'add_product', name: 'x'.repeat(121), needs_confirm: true },
      { type: 'navigate', screen: 'reports' },
      { type: 'receive_stock', items: [{ shop_product_id: 'a', qty: 1, expiry: '15 Dec' }] },
    ]) {
      expect(IntentSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('add_product name "": valid in the contract, never accepted from the model', () => {
    expect(IntentSchema.safeParse({ type: 'add_product', name: '', needs_confirm: true }).success).toBe(true);
    const tool = toolsFor('owner').find((t) => t.function.name === 'add_product')!;
    expect((tool.function.parameters as { properties: { name: { minLength?: number } } }).properties.name.minLength).toBe(1);
  });

  it('request: optional today and last_action; response: resolved.expiring', () => {
    const req: VoiceRequest = {
      text: 'onnu 50 rs', mode: 'owner', shop_id: SHOP_ID, today: TODAY,
      context: { open_bills: [], last_action: { type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', name: 'Maggi' }] } },
    };
    expect(VoiceRequestSchema.safeParse(req).success).toBe(true);
    expect(VoiceRequestSchema.safeParse({ ...req, today: '10-12-2026' }).success).toBe(false);
  });

  it('owner tools include the new intents with JSON schemas; customer tools do not', () => {
    const names = toolsFor('owner').map((t) => t.function.name);
    expect(names).toEqual(expect.arrayContaining(['set_price', 'add_product', 'navigate', 'query_expiring']));
    expect(toolsFor('customer').map((t) => t.function.name)).not.toContain('set_price');
    const setPrice = toolsFor('owner').find((t) => t.function.name === 'set_price')?.function.parameters as { properties: object };
    expect(Object.keys(setPrice.properties)).toEqual(['shop_product_id', 'price_paise', 'applies_to']);
  });
});

describe('set_price', () => {
  it('"sugar ka rate 46 karo": a locked item, rate per kg', () => {
    expect(intents('sugar ka rate 46 karo')).toEqual([{ type: 'set_price', shop_product_id: 'sp-sugar', price_paise: 4600 }]);
  });

  it('"Surf rate 62": two packs tie, the rate fits only 500 g -> picked by price, needs_confirm', () => {
    expect(intents('Surf rate 62')).toEqual([{ type: 'set_price', shop_product_id: 'sp-surf500', price_paise: 6200, needs_confirm: true }]);
  });

  it('"Parle-G vilai pathu rubai": ₹10 fits the 55 g pack, not the 800 g', () => {
    expect(intents('Parle-G vilai pathu rubai')).toEqual([{ type: 'set_price', shop_product_id: 'sp-parle55', price_paise: 1000, needs_confirm: true }]);
  });

  it('Hindi and English forms', () => {
    expect(intents('Maggi ka daam 15 rupaye karo')).toEqual([{ type: 'set_price', shop_product_id: 'sp-maggi', price_paise: 1500 }]);
    expect(intents('Maggi price 15.50')).toEqual([{ type: 'set_price', shop_product_id: 'sp-maggi', price_paise: 1550 }]);
    expect(intents('chini rate chalees')).toEqual([{ type: 'set_price', shop_product_id: 'sp-sugar', price_paise: 4000 }]);
  });

  it('a rate that fits no pack asks, carrying the price for the chip', () => {
    expect(intents('Surf rate 400')).toEqual([{ type: 'set_price', shop_product_id: 'sp-surf1000', price_paise: 40000, needs_confirm: true }]);
    const [q] = intents('Surf rate 900');
    expect(q).toMatchObject({ type: 'ask_clarification', then: 'set_price', price_paise: 90000 });
    expect((q as Extract<Intent, { type: 'ask_clarification' }>).options.map((o) => o.shop_product_id)).toEqual(expect.arrayContaining(['sp-surf500', 'sp-surf1000']));
  });

  it('a locked item whose rate jumps more than 3x still asks to confirm', () => {
    expect(intents('sugar rate 200')).toEqual([{ type: 'set_price', shop_product_id: 'sp-sugar', price_paise: 20000, needs_confirm: true }]);
  });

  it('a rate under ₹1 is a price clarification, never a write', () => {
    expect(intents('sugar rate 0.5')[0]).toMatchObject({ type: 'ask_clarification', then: 'set_price', question: 'What is the rate? Please say the price again.' });
  });

  it('"onnu 50 rs" after one received / added item -> applies_to last_item with that id', () => {
    const one = { type: 'receive_stock' as const, items: [{ shop_product_id: 'sp-maggi', name: 'Maggi Noodles 70 g' }] };
    expect(intents('onnu 50 rs', { last_action: one })).toEqual([{ type: 'set_price', shop_product_id: 'sp-maggi', price_paise: 5000, applies_to: 'last_item' }]);
    const pending = { type: 'add_product' as const, items: [{ name: 'Tiger biscuit' }] };
    expect(intents('onnu 50 rs', { last_action: pending })).toEqual([{ type: 'set_price', price_paise: 5000, applies_to: 'last_item' }]);
  });

  it('review r4: "rendu 20 rupees" right after billing one item asks before changing its rate', () => {
    const billed = { type: 'add_items' as const, items: [{ shop_product_id: 'sp-sugar', name: 'Sugar' }] };
    expect(intents('rendu 20 rupees', { last_action: billed })).toEqual([
      { type: 'set_price', shop_product_id: 'sp-sugar', price_paise: 2000, applies_to: 'last_item', needs_confirm: true },
    ]);
  });

  it('"onnu 50 rs" with no context: last_item without an id (the client knows its last item)', () => {
    expect(intents('onnu 50 rs')).toEqual([{ type: 'set_price', price_paise: 5000, applies_to: 'last_item' }]);
  });

  it('"onnu 50 rs" after several items asks which one', () => {
    const many = { type: 'add_items' as const, items: [{ shop_product_id: 'sp-maggi', name: 'Maggi' }, { shop_product_id: 'sp-sugar', name: 'Sugar' }] };
    const [q] = intents('onnu 50 rs', { last_action: many });
    expect(q).toMatchObject({ type: 'ask_clarification', then: 'set_price', price_paise: 5000, options: [{ shop_product_id: 'sp-maggi', label: 'Maggi' }, { shop_product_id: 'sp-sugar', label: 'Sugar' }] });
  });

  it('in the same breath: "10 Maggi aaya, onnu 15 rs" prices the Maggi just received', () => {
    expect(intents('10 Maggi aaya, onnu 15 rs')).toEqual([
      { type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10 }] },
      { type: 'set_price', shop_product_id: 'sp-maggi', price_paise: 1500, applies_to: 'last_item' },
    ]);
  });

  it('a product with "rupees" but no rate word stays a bill item ("Maggi 10 rupees wala")', () => {
    expect(intents('Maggi 10 rupees wala').some((i) => i.type === 'set_price')).toBe(false);
  });

  it('customers never get set_price', () => {
    expect(intents('Surf rate 62', {}, [], 'customer').some((i) => i.type === 'set_price')).toBe(false);
  });

  it('LLM set_price: only offered ids and valid rates', () => {
    const built = buildSegments('Maggi', shop, { today: TODAY });
    const run = (args: unknown) =>
      validateCalls({ mode: 'owner', calls: [call('set_price', args)], segments: built.segments, context: { open_bills: [] }, fallbackOptions: built.fallbackOptions }).intents.map((p) => p.intent);
    expect(run({ shop_product_id: 'sp-maggi', price_paise: 1500 })).toEqual([{ type: 'set_price', shop_product_id: 'sp-maggi', price_paise: 1500 }]);
    expect(run({ shop_product_id: 'sp-invented', price_paise: 1500 })[0]?.type).toBe('ask_clarification');
    expect(run({ shop_product_id: 'sp-maggi', price_paise: 10 })[0]?.type).toBe('ask_clarification');
  });
});

describe('add_product', () => {
  const tiger = { type: 'add_product', name: 'Tiger biscuit', brand: null, is_loose: false, price_paise: 500, mrp_paise: null, qty: 20, expiry: null, needs_confirm: true, source: 'voice' };

  it('"pudhu item add pannu: Tiger biscuit, anju rubai, irupadhu packet"', () => {
    const got = intents('pudhu item add pannu: Tiger biscuit, anju rubai, irupadhu packet');
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject(tiger);
  });

  it('"naya item Tiger biscuit 5 rupaye 20 packet"', () => {
    expect(intents('naya item Tiger biscuit 5 rupaye 20 packet')[0]).toMatchObject(tiger);
  });

  it('pack size, MRP, expiry and a known brand', () => {
    const [a] = intents('new item Tata Sampann Chana Dal 500 g, MRP 90, rate 85, 12 packet, expiry March 2027');
    expect(a).toMatchObject({ type: 'add_product', name: 'Tata Sampann Chana Dal', brand: 'Tata', pack_size: 500, unit: 'g', mrp_paise: 9000, price_paise: 8500, qty: 12, expiry: '2027-03-31', needs_confirm: true });
  });

  it('loose goods', () => {
    expect(intents('pudhu item: Kambu loose, kilo 60 rubai, 25 kilo')[0]).toMatchObject({ name: 'Kambu', is_loose: true, unit: 'kg', price_paise: 6000 });
  });

  it('"onnu 50 rs" right after it fills its price', () => {
    expect(intents('naya item Tiger biscuit 20 packet, onnu 5 rs')[0]).toMatchObject({ type: 'add_product', name: 'Tiger biscuit', qty: 20, price_paise: 500 });
  });

  it('an item the shop already stocks is a receipt (and a rate change), not a new product', () => {
    expect(intents('pudhu item add pannu: Maggi, 15 rubai, 10 packet')).toEqual([
      { type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10 }] },
      { type: 'set_price', shop_product_id: 'sp-maggi', price_paise: 1500 },
    ]);
  });

  it('a close but uncertain match is offered as an alternative', () => {
    const [a] = intents('naya item Good Day cashew 100 g, 35 rubai, 10 packet');
    expect(a).toMatchObject({ type: 'add_product', needs_confirm: true });
    expect((a as Extract<Intent, { type: 'add_product' }>).alternatives?.[0]?.shop_product_id).toBe('sp-goodday');
  });

  it('no name heard asks for it', () => {
    expect(intents('pudhu item add pannu')[0]).toMatchObject({ type: 'ask_clarification', question: 'Which item is it? Please say the item name.' });
  });

  it('a bill command ends the new item: later items go to the bill', () => {
    const segs = buildSegments('naya item Tiger biscuit 20 packet, Bill 1, 2 Maggi', shop, { today: TODAY }).segments;
    expect(segs.map((s) => (s.type === 'item' ? (s.role ?? 'item') : s.command.kind))).toEqual(['add_product', 'switch_bill', 'item']);
  });

  it('a different pack size of a stocked product is a new product, offered with the stocked pack', () => {
    const [a] = intents('naya item Britannia Good Day 200 g, 30 rubai, 10 packet');
    expect(a).toMatchObject({ type: 'add_product', name: 'Britannia Good Day', pack_size: 200, unit: 'g', alternatives: [{ shop_product_id: 'sp-goodday', label: 'Britannia Good Day 100 g' }] });
  });

  it('LLM add_product is always needs_confirm and validated', () => {
    const built = buildSegments('xyz', shop, { today: TODAY });
    const out = validateCalls({ mode: 'owner', calls: [call('add_product', { name: 'Tiger', price_paise: 500, needs_confirm: false })], segments: built.segments, context: { open_bills: [] } });
    expect(out.intents.map((p) => p.intent)).toContainEqual({ type: 'add_product', name: 'Tiger', price_paise: 500, needs_confirm: true, source: 'voice' });
  });
});

describe('receive_stock with expiry', () => {
  it('"pathu Aavin paal vandhuruku, expiry naalaikku"', () => {
    expect(intents('pathu Aavin paal vandhuruku, expiry naalaikku')).toEqual([
      { type: 'receive_stock', items: [{ shop_product_id: 'sp-aavin', qty: 10, expiry: '2026-12-11' }] },
    ]);
  });

  it('"10 bread aaya, expiry 15 December"', () => {
    expect(intents('10 bread aaya, expiry 15 December')).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-bread', qty: 10, expiry: '2026-12-15' }] }]);
  });

  it('"best before March" in its own piece attaches to the item before it', () => {
    expect(intents('maal aaya, pathu Maggi, best before March')).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10, expiry: '2027-03-31' }] }]);
  });

  it('expiry in the same piece, and each item keeps its own date', () => {
    expect(intents('10 Maggi aaya expiry 5 din, 5 bread aaya expiry naalaikku')).toEqual([
      { type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10, expiry: '2026-12-15' }, { shop_product_id: 'sp-bread', qty: 5, expiry: '2026-12-11' }] },
    ]);
  });

  it('an uncertain product keeps the expiry on the clarification', () => {
    expect(intents('pathu Surf aaya, expiry naalaikku')[0]).toMatchObject({ type: 'ask_clarification', then: 'receive_stock', qty: 10, expiry: '2026-12-11' });
  });

  it('a receipt without an expiry is unchanged', () => {
    expect(intents('10 Maggi aaya')).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10 }] }]);
  });
});

describe('spoken dates', () => {
  const cases: [string, string | null][] = [
    ['naalaikku', '2026-12-11'], ['kal', '2026-12-11'], ['tomorrow', '2026-12-11'], ['inniku', '2026-12-10'], ['aaj', '2026-12-10'],
    ['parso', '2026-12-12'], ['naalanniku', '2026-12-12'], ['day after tomorrow', '2026-12-12'],
    ['anju naal', '2026-12-15'], ['5 din mein', '2026-12-15'], ['in 3 days', '2026-12-13'], ['rendu vaaram', '2026-12-24'],
    ['agle hafte', '2026-12-17'], ['next month', '2027-01-10'], ['3 mahine', '2027-03-10'], ['adutha maasam', '2027-01-10'],
    ['15 December', '2026-12-15'], ['December 15', '2026-12-15'], ['5 December', '2027-12-05'], ['15 Dec 2027', '2027-12-15'],
    ['15/12', '2026-12-15'], ['15-12-2026', '2026-12-15'], ['1.1.27', '2027-01-01'], ['March', '2027-03-31'], ['December', '2026-12-31'],
    ['March 2028', '2028-03-31'], ['Feb', '2027-02-28'], ['pathinanju disambar', '2026-12-15'], ['20th January', '2027-01-20'],
    ['31 February', null], ['something', null], ['', null],
    // review r4: "mai" / "mei" is also how "mein" (in) gets written; it was read as May.
    ['5 din mai', '2026-12-15'], ['2 hafte mai', '2026-12-24'], ['agle mahine mei', '2027-01-10'], ['15 mai', '2027-05-15'], ['mai 15', '2027-05-15'],
  ];
  for (const [text, want] of cases) it(`"${text}" -> ${want}`, () => expect(parseSpokenDate(text, TODAY)).toBe(want));

  it('IST today and short format', () => {
    expect(indiaToday(Date.UTC(2026, 11, 10, 19, 0))).toBe('2026-12-11'); // 00:30 IST
    expect(formatShortDate('2026-12-15', TODAY)).toBe('15 Dec');
    expect(formatShortDate('2027-03-31', TODAY)).toBe('31 Mar 2027');
  });
});

describe('navigate and query_expiring', () => {
  it.each([
    ['stock kaattu', 'stock'], ['orders dikhao', 'orders'], ['open settings', 'settings'], ['bill screen', 'counter'],
    ['stock screen open pannu', 'stock'], ['settings kholo', 'settings'], ['show orders', 'orders'],
  ])('"%s" -> %s', (text, screen) => {
    expect(intents(text)).toEqual([{ type: 'navigate', screen }]);
  });

  it.each(['enna expire aagudhu', 'kya expire ho raha hai', 'what is expiring', 'what is expiring soon', 'edhu expiry aagudhu'])('"%s"', (text) => {
    expect(intents(text)).toEqual([{ type: 'query_expiring' }]);
  });

  it('look-alikes are not navigation: "Surf stock", "order 4821 ready", "stock"', () => {
    expect(intents('Surf stock')[0]?.type).toBe('query_stock');
    expect(intents('order 4821 ready')).toEqual([{ type: 'mark_order_ready', order_code: '4821' }]);
  });

  it('customers get neither', () => {
    expect(intents('stock kaattu', {}, [], 'customer').some((i) => i.type === 'navigate')).toBe(false);
  });
});

describe('echo strings (ta / hi / en)', () => {
  const sp: Intent = { type: 'set_price', shop_product_id: 'sp-surf500', price_paise: 6200 };
  it('set_price', () => {
    expect(echo([sp])).toBe('Surf Excel 500 g: rate ₹62');
    expect(echo([sp], 'ta')).toBe('Surf Excel 500 g விலை ₹62');
    expect(echo([sp], 'hi')).toBe('Surf Excel 500 g का रेट ₹62');
    expect(echo([{ ...sp, needs_confirm: true } as Intent])).toBe('Change Surf Excel 500 g from ₹110 to ₹62?');
    expect(echo([{ type: 'set_price', price_paise: 5000, applies_to: 'last_item' }], 'ta')).toBe('விலை ₹50');
  });

  it('add_product', () => {
    const ap: Intent = { type: 'add_product', name: 'Tiger biscuit', price_paise: 500, qty: 20, needs_confirm: true };
    expect(echo([ap])).toBe('New item: Tiger biscuit, ₹5, 20 packets. Please confirm');
    expect(echo([ap], 'ta')).toBe('புது பொருள்: Tiger biscuit, ₹5, 20 பாக்கெட். உறுதி செய்யுங்க');
    expect(echo([ap], 'hi')).toBe('नया आइटम: Tiger biscuit, ₹5, 20 पैकेट. कन्फर्म कीजिए');
    // New-item reply fix: a voice card's alternatives are shown on the card, not spoken (was "Is this
    // Surf Excel 500 g?"); a photo read still asks.
    expect(echo([{ ...ap, alternatives: [{ shop_product_id: 'sp-surf500', label: 'Surf Excel 500 g' }] } as Intent])).toBe('New item: Tiger biscuit, ₹5, 20 packets. Please confirm');
    expect(echo([{ ...ap, alternatives: [{ shop_product_id: 'sp-surf500', label: 'Surf Excel 500 g' }] } as Intent], 'hi')).toBe('नया आइटम: Tiger biscuit, ₹5, 20 पैकेट. कन्फर्म कीजिए');
    expect(echo([{ ...ap, source: 'image', alternatives: [{ shop_product_id: 'sp-surf500', label: 'Surf Excel 500 g' }] } as Intent])).toBe('Is this Surf Excel 500 g?');
    expect(echo([{ ...ap, source: 'image', alternatives: [{ shop_product_id: 'sp-surf500', label: 'Surf Excel 500 g' }] } as Intent], 'hi')).toBe('क्या यह Surf Excel 500 g है?');
  });

  it('receive with expiry', () => {
    const rs: Intent = { type: 'receive_stock', items: [{ shop_product_id: 'sp-aavin', qty: 10, expiry: '2026-12-11' }] };
    expect(echo([rs])).toBe('Stock in: 10 × Aavin Milk 500 ml, expiry 11 Dec');
    expect(echo([rs], 'ta')).toBe('ஸ்டாக் வரவு: 10 × Aavin Milk 500 ml, காலாவதி 11 Dec');
    expect(echo([rs], 'hi')).toBe('स्टॉक आया: 10 × Aavin Milk 500 ml, एक्सपायरी 11 Dec');
  });

  it('navigate and expiring', () => {
    expect(echo([{ type: 'navigate', screen: 'stock' }])).toBe('Opening stock');
    expect(echo([{ type: 'navigate', screen: 'orders' }], 'ta')).toBe('ஆர்டர்கள் திறக்கிறேன்');
    expect(echo([{ type: 'navigate', screen: 'settings' }], 'hi')).toBe('सेटिंग्स खोल रहा हूँ');
    const q: Intent = { type: 'query_expiring' };
    expect(echo([q], 'en', { expiring: [] })).toBe('Nothing expires in the next 7 days');
    expect(echo([q], 'en', { expiring: null })).toBe('Here is what is expiring soon');
    expect(echo([q], 'en', { expiring: [{ shop_product_id: 'sp-aavin', name: 'Aavin Milk 500 ml', qty: 6, expiry: '2026-12-11', days_left: 1 }] })).toBe(
      'Expiring soon: 6 × Aavin Milk 500 ml (11 Dec)',
    );
    expect(echo([q], 'en', { expiring: [{ shop_product_id: 'x', name: 'Paneer', qty: 2.5, unit: 'kg', expiry: '2026-12-11', days_left: 1 }] })).toBe('Expiring soon: 2.5 kg Paneer (11 Dec)');
    // Past its date: said as expired, never as "soon".
    const old = { shop_product_id: 'p', name: 'Amul Fresh Paneer 200 g', qty: 37, expiry: '2026-12-08', days_left: -2 };
    const soon = { shop_product_id: 'sp-aavin', name: 'Aavin Milk 500 ml', qty: 6, expiry: '2026-12-11', days_left: 1 };
    expect(echo([q], 'en', { expiring: [old, soon] })).toBe('Already expired: 37 × Amul Fresh Paneer 200 g (8 Dec). Expiring soon: 6 × Aavin Milk 500 ml (11 Dec)');
    expect(echo([q], 'en', { expiring: [old] })).toBe('Already expired: 37 × Amul Fresh Paneer 200 g (8 Dec)');
    expect(echo([q], 'ta', { expiring: [old] })).toMatch(/^ஏற்கனவே காலாவதி ஆனது: /);
    expect(echo([q], 'hi', { expiring: [old] })).toMatch(/^एक्सपायर हो चुके: /);
    expect(echo([q], 'ta', { expiring: [] })).toBe('அடுத்த 7 நாளில் எதுவும் காலாவதி ஆகவில்லை');
    expect(echo([q], 'hi', { expiring: null })).toBe('जल्द एक्सपायर होने वाले आइटम ये हैं');
  });
});

describe('pipeline: every new phrase needs no LLM', () => {
  beforeEach(() => clearCatalogueCache());

  const run = async (text: string, extra: Partial<VoiceRequest> = {}, rpc?: (name: string, args: unknown) => unknown) => {
    const fb = fakeClient();
    if (rpc) (fb.client as unknown as { rpc: unknown }).rpc = async (n: string, a: unknown) => rpc(n, a);
    const fm = fetchMock();
    const request = VoiceRequestSchema.parse({ text, mode: 'owner', shop_id: SHOP_ID, today: TODAY, ...extra });
    const res = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
    expect(VoiceResponseSchema.safeParse(res.response).success).toBe(true);
    return { res: res.response, llm: fm.llmCalls() };
  };

  it.each([
    'Surf rate 62', 'Parle-G vilai pathu rubai', 'sugar ka rate 46 karo', 'onnu 50 rs',
    'pathu Aavin paal vandhuruku, expiry naalaikku', '10 bread aaya, expiry 15 December', 'maal aaya, pathu Maggi, best before March',
    'stock kaattu', 'orders dikhao', 'open settings', 'bill screen', 'enna expire aagudhu', 'kya expire ho raha hai', 'what is expiring',
  ])('"%s"', async (text) => {
    const { res, llm } = await run(text);
    expect(llm).toBe(0);
    expect(res.fast_path).toBe(true);
    expect(res.intents.length).toBeGreaterThan(0);
  });

  // New-item reply fix (case 3): at the counter "new item" goes through the new-item path (one text
  // model call, deterministic fallback), so these two are no longer model-free. Was: llm 0, fast path.
  it.each(['pudhu item add pannu: Tiger biscuit, anju rubai, irupadhu packet', 'naya item Tiger biscuit 5 rupaye 20 packet'])('"%s" -> the new-item card (one model call)', async (text) => {
    const { res, llm } = await run(text);
    expect(llm).toBe(1);
    expect(res.intents).toHaveLength(1);
    expect(res.intents[0]).toMatchObject({ type: 'add_product', name: 'Tiger biscuit', price_paise: 500, qty: 20, needs_confirm: true });
  });

  it('query_expiring reads get_expiring (0016 row shape) and speaks it', async () => {
    const rows = [
      { shop_product_id: 'sp-aavin', sku: 'aavin-500', name: 'Aavin Milk 500 ml', brand: 'Aavin', unit: 'pcs', is_loose: false, stock: 6, expires_on: '2026-12-11', days_left: 1 },
      { bogus: true },
    ];
    const seen: unknown[] = [];
    const { res } = await run('enna expire aagudhu', { language_hint: 'en' }, (n, a) => {
      seen.push([n, a]);
      return { data: rows, error: null };
    });
    expect(seen).toEqual([['get_expiring', { p_days: 7 }]]);
    expect(res.resolved?.expiring).toEqual([{ shop_product_id: 'sp-aavin', name: 'Aavin Milk 500 ml', qty: 6, unit: 'pcs', expiry: '2026-12-11', days_left: 1 }]);
    expect(res.echo_text).toBe('Expiring soon: 6 × Aavin Milk 500 ml (11 Dec)');
  });

  it('ui_language decides the reply language (echo text), not the spoken language', async () => {
    const en = await run('stock kaattu', { language_hint: 'ta' });
    const ta = await run('enna expire aagudhu', { language_hint: 'en', ui_language: 'ta' }, () => ({ data: [], error: null }));
    const hi = await run('enna expire aagudhu', { language_hint: 'ta', ui_language: 'hi' }, () => ({ data: [], error: null }));
    expect(en.res.reply_language).toBe('ta');
    expect(ta.res.reply_language).toBe('ta');
    expect(ta.res.echo_text).toMatch(/[\u0B80-\u0BFF]/);
    expect(hi.res.reply_language).toBe('hi');
    expect(hi.res.echo_text).toMatch(/[\u0900-\u097F]/);
  });

  it('query_expiring without the RPC still answers (client shows its own list)', async () => {
    const { res } = await run('what is expiring', {}, () => ({ data: null, error: { message: 'function does not exist' } }));
    expect(res.intents).toEqual([{ type: 'query_expiring' }]);
    expect(res.resolved).toBeUndefined();
    expect(res.echo_text).toBe('Here is what is expiring soon');
  });

  it('today defaults to IST when the client does not send it', async () => {
    const fb = fakeClient();
    const fm = fetchMock();
    const request = VoiceRequestSchema.parse({ text: '10 Maggi aaya, expiry naalaikku', mode: 'owner', shop_id: SHOP_ID });
    const res = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
    const rs = res.response.intents[0] as Extract<Intent, { type: 'receive_stock' }>;
    expect(rs.items[0]?.expiry).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('customer mode is unchanged: no owner phrases', async () => {
    const fb = fakeClient({ role: 'customer' });
    const fm = fetchMock({ llm: () => [] });
    const request = VoiceRequestSchema.parse({ text: 'stock kaattu', mode: 'customer', shop_id: SHOP_ID, today: TODAY });
    const res = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
    expect(res.response.intents.some((i) => i.type === 'navigate')).toBe(false);
  });
});

describe('get_expiring row mapping (integration)', () => {
  it('maps stock / expires_on onto qty / expiry and keeps contract-shaped rows', async () => {
    const { fromExpiringRow } = await import('../pipeline.ts');
    expect(fromExpiringRow({ shop_product_id: 'a', name: 'Paneer', stock: '3', expires_on: '2026-12-12', days_left: 2 })).toEqual({
      shop_product_id: 'a', name: 'Paneer', qty: 3, expiry: '2026-12-12', days_left: 2,
    });
    // 0021: what has expired, else what carries the nearest date; never the whole stock.
    const lot = { shop_product_id: 'a', name: 'P', stock: 15, expires_on: '2026-12-09', days_left: -1, expiry_qty: 3 };
    expect(fromExpiringRow({ ...lot, expired_qty: 5 })).toMatchObject({ qty: 5 });
    expect(fromExpiringRow({ ...lot, expired_qty: 0 })).toMatchObject({ qty: 3 });
    expect(fromExpiringRow({ shop_product_id: 'a', name: 'P', qty: 1, expiry: '2026-12-12', days_left: 2 })).toMatchObject({ qty: 1, expiry: '2026-12-12' });
    expect(fromExpiringRow(null)).toBeNull();
  });
});
