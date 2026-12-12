// Bugs found in a live end-to-end run at the Mylapore shop (12 Dec). Every sentence below was said
// there. Rule for all of them: what is not clear is asked, never written.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import { segmentUtterance } from '../../lang/segment.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { clarifyText } from '../echo-text.ts';
import { liveShop, run as runShop } from './live-shop.ts';
import type { ToolCall } from './fake-backend.ts';

beforeEach(() => clearCatalogueCache());

const asks = (intents: readonly Intent[]) => intents.filter((i): i is Extract<Intent, { type: 'ask_clarification' }> => i.type === 'ask_clarification');
const line = (shop_product_id: string, qty: number) => ({ shop_product_id, name: liveShop().find((c) => c.shop_product_id === shop_product_id)!.name, qty });
const THREE = [line('surf500', 1), line('parle130', 3), line('maggi4', 2)];
const onBill = (lines = THREE, more: Record<string, unknown> = {}) => ({ open_bills: [1], active_bill: 1, bill_lines: [{ bill_no: 1, lines }], ...more });

describe('1: only a sentence that names the bill cancels the bill', () => {
  /** What the model answered live: the whole bill. */
  const badModel = (): ToolCall[] => [{ name: 'cancel_bill', args: { bill_no: 1 } }];
  const run = (text: string, ctx: Record<string, unknown> = onBill()) => runShop(text, { ctx, llm: badModel });

  for (const t of ['last item cancel', 'last item remove', 'kadaisi item venaam', 'last wala hatao', 'adha venaam', 'Last item. Cancel.', 'கடைசி ஐட்டம் வேணாம்', 'लास्ट वाला हटाओ'])
    it(`"${t}" takes the last line off, without the model`, async () => {
      const { res, fm } = await run(t);
      expect(res.intents).toEqual([{ type: 'remove_item', target: 'last' }]);
      expect(fm.llmCalls()).toBe(0);
      expect(res.fast_path).toBe(true);
      expect(res.echo_text).toContain('2 items');
    });

  for (const t of ['Maggi venaam', 'Maggi remove pannu', 'Maggi hatao', 'Maggi cancel', 'cancel Maggi', 'no, Maggi hatao', 'மேகி வேண்டாம்', 'bill-la irundhu Maggi hatao', 'rendu Maggi cancel'])
    it(`"${t}" takes that line off, without the model`, async () => {
      const { res, fm } = await run(t);
      expect(res.intents).toEqual([{ type: 'remove_item', target: 'maggi4' }]);
      expect(fm.llmCalls()).toBe(0);
    });

  it('"bill cancel", "Bill 2 cancel", "bill-a cancel pannu" still cancel the bill', async () => {
    const two = onBill(THREE, { open_bills: [1, 2] });
    for (const [t, n] of [['bill cancel', 1], ['Bill 2 cancel', 2], ['bill-a cancel pannu', 1], ['Bill 1, cancel', 1], ['cancel bill 2', 2], ['indha bill cancel', 1], ['பில்லை கேன்சல் பண்ணு', 1]] as const)
      expect((await runShop(t, { ctx: two })).res.intents, t).toEqual([{ type: 'cancel_bill', bill_no: n }]);
  });

  it('nothing clear to remove: one line, no chips, nothing changes', async () => {
    for (const t of ['cancel', 'venaam', 'ellaam cancel', 'last bill cancel', 'rendu cancel', 'last rendu item cancel', 'Bill 1 close venaam', 'Maggi cancel rendu Surf', 'order 4821 cancel']) {
      const { res } = await run(t);
      expect(res.intents, t).toHaveLength(1);
      expect(res.intents[0], t).toMatchObject({ type: 'ask_clarification', question: clarifyText('en', 'remove_what'), options: [] });
    }
  });

  it('a model cancel_bill is dropped when the words did not name the bill', async () => {
    for (const t of ['Maggi illa', 'rendu Maggi aur Surf hatao', 'adhu thappu, maathu']) {
      const { res, fm } = await run(t);
      expect(fm.llmCalls(), t).toBe(1);
      expect(res.intents.map((i) => i.type), t).not.toContain('cancel_bill');
      expect(res.intents.length, t).toBeGreaterThan(0);
    }
  });

  it('an item that is not on the bill, an empty bill, two lines that fit, another quantity: asked', async () => {
    expect(asks((await run('Colgate venaam')).res.intents)[0]).toMatchObject({ question: 'Colgate Strong Teeth 100 g is not on Bill 1. Nothing was removed.', options: [] });
    expect(asks((await run('Surf 1 kg venaam')).res.intents)[0]!.question).toContain('is not on Bill 1');
    expect(asks((await run('last item cancel', onBill([]))).res.intents)[0]).toMatchObject({ question: 'Bill 1 is empty. Nothing to remove.', options: [] });
    const both = (await run('Maggi venaam', onBill([line('maggi70', 1), line('maggi4', 2)]))).res.intents;
    expect(asks(both)[0]).toMatchObject({ question: clarifyText('en', 'remove_which'), then: 'remove_item', bill_no: 1 });
    expect(asks(both)[0]!.options.map((o) => o.shop_product_id)).toEqual(['maggi70', 'maggi4']);
    expect(asks((await run('oru Parle-G cancel')).res.intents)[0]).toMatchObject({ then: 'remove_item', options: [{ shop_product_id: 'parle130' }] });
  });

  it('names its own bill, and leaves the rest of the sentence alone', async () => {
    const ctx = { open_bills: [1, 2], active_bill: 1, bill_lines: [{ bill_no: 1, lines: THREE }, { bill_no: 2, lines: [line('maggi70', 1)] }] };
    expect((await run('Bill 2 Maggi cancel', ctx)).res.intents).toEqual([{ type: 'remove_item', bill_no: 2, target: 'maggi70' }]);
    const { res, fm } = await run('last item cancel pannu, oru Maggi');
    expect(res.intents.map((i) => i.type)).toEqual(['remove_item', 'add_items']);
    expect(fm.llmCalls()).toBe(0);
  });

  it('customers and the scan sheet read the words as before', () => {
    expect(segmentUtterance('Maggi venaam', { owner: false }).some((s) => s.type === 'item' && s.role)).toBe(false);
    expect(segmentUtterance('Maggi venaam', { scan: true }).some((s) => s.type === 'item' && s.role === 'remove')).toBe(false);
  });
});

describe('2: the khata words put the closed bill on credit, never item chips', () => {
  for (const t of ['khata', 'khata-la podu', 'khata la podu', 'kanakku-la podu', 'kanakku la podu', 'udhaar', 'udhaari', 'credit', 'baaki', 'apparam tharen', 'appuram tharen', 'kadan-la ezhudhu', 'khaate mein likho', 'baad mein dunga', 'கணக்குல போடு', 'அப்புறம் தரேன்', 'उधारी', 'खाते में डालो', 'बाकी'])
    it(`"${t}" -> mark_paid credit, without the model`, async () => {
      const { res, fm } = await runShop(t);
      expect(res.intents).toEqual([{ type: 'mark_paid', mode: 'credit' }]);
      expect(fm.llmCalls()).toBe(0);
      expect(res.echo_text).toBe('Credit (unpaid)');
    });

  it('"Bill 1 close, khata-la podu" in one breath', async () => {
    const { res, fm } = await runShop('Bill 1 close, khata-la podu', { ctx: onBill() });
    expect(res.intents.map((i) => i.type)).toEqual(['close_bill', 'mark_paid']);
    expect(fm.llmCalls()).toBe(0);
  });

  it('the same words elsewhere keep their meaning', async () => {
    expect((await runShop('kanakku sollu')).res.intents).toEqual([{ type: 'briefing', action: 'play' }]);
    expect((await runShop('inniku kanakku')).res.intents).toEqual([{ type: 'briefing', action: 'play' }]);
    expect((await runShop('Colgate baaki evlo')).res.intents[0]).toMatchObject({ type: 'query_stock' });
    expect((await runShop('GPay')).res.intents[0]).toMatchObject({ type: 'mark_paid', mode: 'upi' });
    for (const t of ['kanakku', 'apparam', 'apparam rendu Maggi']) expect((await runShop(t)).res.intents.map((i) => i.type), t).not.toContain('mark_paid');
  });
});

describe('3: a pack size said with a rate picks that pack', () => {
  const rate = async (t: string) => {
    const { res, fm } = await runShop(t);
    expect(fm.llmCalls(), t).toBe(0);
    return res;
  };
  for (const [t, id, paise] of [
    ['Surf Excel 1 kg rate 115', 'surf1000', 11500],
    ['Surf Excel 500 g rate 60', 'surf500', 6000],
    ['Surf Excel 1kg rate 115', 'surf1000', 11500],
    ['Surf Excel rate 1 kg 115', 'surf1000', 11500],
    ['Surf Excel rate 115 1 kg', 'surf1000', 11500],
    ['Surf Excel 1 kilo vilai nooru pathinanju', 'surf1000', 11500],
    ['Surf Excel 1 kilo nooru pathinanju rubai vilai', 'surf1000', 11500],
    ['சர்ப் எக்செல் 1 கிலோ விலை 115', 'surf1000', 11500],
    ['Fortune oil 5 litre rate 840', 'fortune5', 84000],
    ['Parle-G 130 g rate 11', 'parle130', 1100],
  ] as const)
    it(`"${t}"`, async () => expect((await rate(t)).intents).toEqual([{ type: 'set_price', shop_product_id: id, price_paise: paise }]));

  it('"Parle-G 130 g rate 500" asks about that pack, with the old and the new rate', async () => {
    const res = await rate('Parle-G 130 g rate 500');
    expect(res.intents).toEqual([{ type: 'set_price', shop_product_id: 'parle130', price_paise: 50000, needs_confirm: true }]);
    expect(res.echo_text).toMatch(/^Change Parle-G.* 130 g from ₹10 to ₹500\?$/);
  });

  it('no size, or a size no pack has: asked, with the rate kept for the chip', async () => {
    for (const t of ['Surf Excel rate 115', 'Surf Excel 3 kg rate 300', 'Idhayam 1 litre rate 500']) {
      const res = await rate(t);
      expect(asks(res.intents), t).toHaveLength(1);
      expect(asks(res.intents)[0], t).toMatchObject({ then: 'set_price' });
      expect(res.intents.some((i) => i.type === 'set_price'), t).toBe(false);
    }
  });

  it('a loose item keeps its per-kilo rate; a part-kilo rate is asked', async () => {
    expect((await rate('sugar rate 46')).intents).toEqual([{ type: 'set_price', shop_product_id: 'sugar', price_paise: 4600 }]);
    expect((await rate('sugar 1 kilo rate 46')).intents).toEqual([{ type: 'set_price', shop_product_id: 'sugar', price_paise: 4600 }]);
    expect((await rate('sugar rate half kilo 25')).intents).toMatchObject([{ type: 'set_price', needs_confirm: true }]);
  });
});

describe('4: a fraction of a packed item is asked, never billed', () => {
  for (const t of ['half Maggi', 'ara Maggi', 'aadha Maggi', 'kaal Maggi', 'onnarai Maggi', 'ara packet Maggi', 'dedh Maggi', '2.5 Maggi', 'आधा मैगी', 'ஒன்றரை மேகி'])
    it(`"${t}"`, async () => {
      const { res, fm } = await runShop(t);
      expect(res.intents).toHaveLength(1);
      expect(asks(res.intents)[0]).toMatchObject({ question: expect.stringMatching(/^Maggi( Masala Noodles)? is sold per packet\. How many packets\?$/), options: [{ shop_product_id: 'maggi70' }], then: 'add_items' });
      expect(asks(res.intents)[0]).not.toHaveProperty('qty');
      expect(fm.llmCalls()).toBe(0);
    });

  it('in Tamil and Hindi', async () => {
    expect(asks((await runShop('ara Maggi', { language: 'ta' })).res.intents)[0]?.question).toBe('Maggi பாக்கெட் கணக்குல தான். எத்தனை பாக்கெட்?');
    expect(asks((await runShop('aadha Maggi', { language: 'hi' })).res.intents)[0]?.question).toBe('Maggi पैकेट में मिलता है। कितने पैकेट?');
  });

  it('loose items take a fraction: "ara kilo sakkarai" is 0.5 kg', async () => {
    for (const [t, qty] of [['ara kilo sakkarai', 0.5], ['half kilo sugar', 0.5], ['onnarai kilo sakkarai', 1.5], ['kaal kilo sakkarai', 0.25]] as const)
      expect((await runShop(t)).res.intents, t).toMatchObject([{ type: 'add_items', items: [{ shop_product_id: 'sugar', qty, unit: 'kg' }] }]);
  });

  it('the other items of the sentence are still added, in order', async () => {
    const { res } = await runShop('rendu Colgate, half Maggi, ara kilo sakkarai');
    expect(res.intents.filter((i) => i.type === 'add_items').flatMap((i) => i.items.map((x) => [x.shop_product_id, x.qty]))).toEqual([['colgate', 2], ['sugar', 0.5]]);
    expect(asks(res.intents)).toHaveLength(1);
  });

  it('the model cannot bill or set a fraction either', async () => {
    for (const call of [
      { name: 'add_items', args: { items: [{ shop_product_id: 'maggi70', qty: 0.5, unit: 'pcs', spoken: 'Maggi', confidence: 0.9 }] } },
      { name: 'set_qty', args: { shop_product_id: 'maggi70', qty: 0.5 } },
    ]) {
      const { res } = await runShop('andha Maggi innum konjam kammi', { llm: () => [call] });
      expect(res.intents.map((i) => i.type), call.name).toEqual(['ask_clarification']);
    }
  });
});

describe('5: an amount that fits no pack is asked; plain "oil" asks which oil', () => {
  const ids = (i: readonly Intent[]) => asks(i)[0]?.options.map((o) => o.shop_product_id);

  it('"250 ml oil" adds nothing and offers the oils', async () => {
    const { res, fm } = await runShop('250 ml oil');
    expect(res.intents).toHaveLength(1);
    expect(asks(res.intents)[0]).toMatchObject({ question: 'Which oil?', then: 'add_items' });
    expect(fm.llmCalls()).toBe(0);
  });

  for (const [t, packs, size] of [
    ['250 ml Fortune oil', ['fortune1', 'fortune5'], '250 ml'],
    ['250 ml Fortune Sunflower oil', ['fortune1', 'fortune5'], '250 ml'],
    ['1.5 litre Gold Winner', ['goldwinner1', 'goldwinner5'], '1.5 L'],
    ['100 g Parle-G', ['parle56', 'parle130', 'parle250', 'parle800'], '100 g'],
    ['300 g Maggi', ['maggi70', 'maggi4', 'maggi12'], '300 g'],
    ['750 g Surf Excel', ['surf500', 'surf1000', 'surf2000'], '750 g'],
  ] as const)
    it(`"${t}" asks which pack`, async () => {
      const { res, fm } = await runShop(t);
      expect(res.intents).toHaveLength(1);
      expect(ids(res.intents)).toEqual(packs);
      expect(asks(res.intents)[0]?.question).toContain(`There is no ${size} pack of `);
      expect(fm.llmCalls()).toBe(0);
    });

  it('"oil", "ennai", "tel", "cooking oil", "rendu oil", "2 litre oil": which oil, with the number kept', async () => {
    for (const [t, qty] of [['oil', undefined], ['ennai', undefined], ['tel', undefined], ['cooking oil', undefined], ['எண்ணெய்', undefined], ['तेल', undefined], ['rendu oil', 2], ['2 litre oil', 2], ['1 litre oil', 1]] as const) {
      const { res } = await runShop(t);
      expect(res.intents, t).toHaveLength(1);
      expect(asks(res.intents)[0]?.question, t).toBe('Which oil?');
      expect(ids(res.intents)?.length, t).toBeGreaterThan(1);
      expect(asks(res.intents)[0]?.qty, t).toBe(qty);
    }
    expect(ids((await runShop('2 litre oil')).res.intents)).not.toContain('fortune5');
  });

  it('plain "oil" is never a receipt or a rate of one brand either', async () => {
    expect(asks((await runShop('oil 10 vandhuchu')).res.intents)[0]).toMatchObject({ then: 'receive_stock' });
    expect((await runShop('oil rate 170')).res.intents.map((i) => i.type)).toEqual(['ask_clarification']);
  });

  it('whole packs are billed as before', async () => {
    for (const [t, id, qty] of [
      ['1 litre Fortune oil', 'fortune1', 1], ['rendu litre Fortune oil', 'fortune1', 2], ['Fortune oil', 'fortune1', 1], ['half kg Surf Excel', 'surf500', 1],
      ['2 kg Surf Excel', 'surf2000', 1], ['200 g paneer', 'paneer', 1], ['half litre Idhayam', 'idhayam500', 1], ['coconut oil', 'coconut500', 1], ['Gold Winner oil', 'goldwinner1', 1],
    ] as const)
      expect((await runShop(t)).res.intents, t).toMatchObject([{ type: 'add_items', items: [{ shop_product_id: id, qty }] }]);
  });
});

describe('6: a customer is never told that expired stock is available', () => {
  const ask = (more: Record<string, unknown>) =>
    runShop('paneer irukka', {
      mode: 'customer',
      catalogue: liveShop().map((c) => (c.shop_product_id === 'paneer' ? { ...c, stock: 37, ...more } : c)),
      llm: () => [{ name: 'query_stock', args: { shop_product_ids: ['paneer'] } }],
    });
  it('37 packets that expired on 10 Dec: out of stock', async () => {
    const { res } = await ask({ expires_on: '2026-12-10', expiry_qty: 37 });
    expect(res.resolved?.stock_answers?.[0]).toMatchObject({ shop_product_id: 'paneer', stock_band: 'out_of_stock' });
  });
  it('good stock: in stock as before', async () => {
    expect((await ask({ expires_on: '2026-12-20', expiry_qty: 37 })).res.resolved?.stock_answers?.[0]?.stock_band).toBe('in_stock');
    expect((await ask({})).res.resolved?.stock_answers?.[0]?.stock_band).toBe('in_stock');
  });
});

describe('8a: the bill total is read out', () => {
  const total = (text: string, ctx: Record<string, unknown> = onBill()) => runShop(text, { ctx, llm: () => [{ name: 'close_bill', args: {} }] });
  for (const [t, no] of [
    ['Bill 1 total evlo', 1], ['total evlo', undefined], ['kitna hua', undefined], ['total kitna hua', undefined], ['Bill 1 total evlo?', 1],
    ['பில் 1 டோட்டல் எவ்வளவு', 1], ['மொத்தம் எவ்வளவு', undefined], ['कितना हुआ', undefined], ['टोटल कितना हुआ', undefined],
  ] as const)
    it(`"${t}" reads the total, without the model and without chips`, async () => {
      const { res, fm } = await total(t);
      expect(res.intents).toEqual([{ type: 'bill_total', ...(no ? { bill_no: no } : {}) }]);
      expect(res.fast_path).toBe(true);
      expect(fm.llmCalls()).toBe(0);
      expect(res.echo_text).toMatch(/^Bill 1, 3 items, ₹\d+$/);
    });
  it('an item called "Total", a stock question and "total karo" keep their meaning', () => {
    const kinds = (t: string) => segmentUtterance(t).map((s) => (s.type === 'item' ? (s.role ?? 'item') : s.command.kind));
    for (const t of ['Lifebuoy Total rendu', 'Surf evlo irukku', 'total karo', 'Bill 1 close', 'Surf kitna bacha']) expect(kinds(t), t).not.toContain('bill_total');
    expect(kinds('Surf rendu, total evlo')).toEqual(['item', 'bill_total']);
  });
});

describe('8b: customer replies follow the language the customer picked', () => {
  it('Tamil speech with the English screen gets an English reply, in text and voice', async () => {
    for (const ui of ['en', 'ta', 'hi'] as const) {
      const { res } = await runShop('மேகி ரெண்டு', { mode: 'customer', language: ui });
      expect(res.reply_language).toBe(ui);
      if (ui === 'en') expect(res.echo_text).not.toMatch(/[\u0900-\u097f\u0b80-\u0bff]/);
    }
  });
});
