// App side of the bugs found in the live run of 12 Dec (real bill store, close sheet and voice store;
// only the server is faked).
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage } from '@/lib/i18n.ts';

import { useBillStore } from '../billStore.ts';
import { useCloseFlow } from '../closeFlow.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());
const setPrice = vi.hoisted(() => vi.fn());
const closeBill = vi.hoisted(() => vi.fn());
const markBillPaid = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid, closeBill, getBriefing: vi.fn(), getCatalogue: vi.fn(async () => []), createProduct: vi.fn(), setPrice, getExpiring: vi.fn() }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio: vi.fn(), ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: 's@upi' } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel: vi.fn() }) }));

const { applyTapIntents, setOwnerStockLevels, useOwnerVoice } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');

const item = (id: string, name: string, price_paise: number, pack_size: number | null = null, unit = 'pcs') => ({
  shop_product_id: id, product_id: `p-${id}`, name, brand: null, category: 'x', pack_size, unit, is_loose: false, price_paise, mrp_paise: price_paise, stock: 50, reorder_level: 1, gtin: null,
});
const ITEMS = [item('surf', 'Surf Excel 500 g', 6000, 500, 'g'), item('parle', 'Parle-G Biscuits 130 g', 1000, 130, 'g'), item('maggi', 'Maggi 70 g', 1400, 70, 'g')];
const add = (id: string, qty: number) => ({ type: 'add_items', bill_no: 1, items: [{ shop_product_id: id, qty, unit: 'pcs', spoken: id, confidence: 1 }] });
const say = async (intents: unknown[], echo = 'echo', text = 'x') => {
  invokeVoice.mockResolvedValue({ transcript: text, language: 'en-IN', intents, echo_text: echo, model: null, fast_path: true, timings: {} } as unknown as VoiceResponse);
  await useOwnerVoice.getState().sendText(text);
};
const lines = () => (useBillStore.getState().bills[1]?.lines ?? []).map((l) => l.shop_product_id);
const voice = () => useOwnerVoice.getState();

beforeEach(() => {
  vi.useFakeTimers();
  for (const m of [invokeVoice, speak, setPrice, closeBill, markBillPaid]) m.mockReset();
  closeBill.mockResolvedValue({ bill_id: 'b1', shop_id: 'shop', bill_no: 1, lines: [], created_at: '2026-12-12T05:00:00Z', created: true, total_paise: 6000 });
  markBillPaid.mockResolvedValue({});
  useCloseFlow.getState().dismiss();
  useBillStore.setState({ bills: {}, active: null, history: [] });
  const index = new Map(ITEMS.map((c) => [c.shop_product_id, c]));
  useOwnerCatalogue.setState({ shopId: 'shop', items: ITEMS, index, ready: Promise.resolve(index) } as never);
  voice().clear();
  useOwnerVoice.setState({ busy: false });
  setUiLanguage('en');
});
afterEach(() => {
  useCloseFlow.getState().dismiss();
  vi.useRealTimers();
});

describe('1: a bill cancelled by voice can be brought back', () => {
  it('"bill cancel" on a bill with lines offers Undo, and Undo restores every line', async () => {
    await say([add('surf', 1), add('parle', 3), add('maggi', 2)]);
    await say([{ type: 'cancel_bill', bill_no: 1 }], 'Bill 1 cancelled');
    expect(useBillStore.getState().bills[1]).toBeUndefined();
    expect(voice().undo?.label).toBe('Undo');
    await voice().runUndo();
    expect(lines()).toEqual(['surf', 'parle', 'maggi']);
  });

  it('"last item cancel" takes one line off, with Undo', async () => {
    await say([add('surf', 1), add('parle', 3), add('maggi', 2)]);
    await say([{ type: 'remove_item', target: 'last' }]);
    expect(lines()).toEqual(['surf', 'parle']);
    await voice().runUndo();
    expect(lines()).toEqual(['surf', 'parle', 'maggi']);
  });

  it('a "which one should I remove?" chip removes that line, and never adds one', async () => {
    await say([add('surf', 1), add('parle', 3)]);
    await say([{ type: 'ask_clarification', question: 'Which one should I remove?', options: [{ shop_product_id: 'surf', label: 'Surf' }, { shop_product_id: 'parle', label: 'Parle-G' }], spoken_phrase: 'x', then: 'remove_item', bill_no: 1 }]);
    await voice().pickChip(0, 'surf');
    expect(lines()).toEqual(['parle']);
  });
});

describe('2: khata after "Bill 1 close"', () => {
  const credit = { type: 'mark_paid', mode: 'credit' };

  it('the just-closed bill is recorded as credit and shown as "Credit (unpaid)"', async () => {
    await say([add('surf', 1)]);
    await say([{ type: 'close_bill', bill_no: 1 }]);
    await say([credit], 'Credit (unpaid)', 'khata-la podu');
    expect(markBillPaid.mock.calls[0]?.[0]).toMatchObject({ p_bill_id: 'b1', p_mode: 'credit' });
    expect(voice().feedback?.text).toBe('Credit (unpaid)');
    expect(voice().clarifications).toEqual([]);
  });

  it.each([['en', 'There is no closed bill to put on credit. Say “Bill 1 close” first.'], ['ta', 'கடன் கணக்கில் போட முடிந்த பில் எதுவும் இல்லை. முதலில் “பில் 1 close” சொல்லுங்கள்.'], ['hi', 'उधार में डालने के लिए कोई बंद बिल नहीं है। पहले “बिल 1 close” बोलिए।']] as const)('no closed unpaid bill (%s): one line, nothing written', async (lang, line) => {
    setUiLanguage(lang);
    await say([add('surf', 1)]); // an open bill is not a closed one
    await say([credit], 'Credit (unpaid)', 'khata');
    expect(voice().feedback).toMatchObject({ kind: 'error', text: line });
    expect(voice().clarifications).toEqual([]);
    expect(markBillPaid).not.toHaveBeenCalled();
    expect(lines()).toEqual(['surf']);
  });
});

describe('3: "Parle-G 130 g rate 500"', () => {
  it('asks "Change … from ₹10 to ₹500?", and writes only after Yes', async () => {
    setPrice.mockResolvedValue({ shop_product_id: 'parle', price_paise: 50000, old_price_paise: 1000, mrp_paise: 1000, above_mrp: true });
    await say([{ type: 'set_price', shop_product_id: 'parle', price_paise: 50000, needs_confirm: true }], 'Change Parle-G Biscuits 130 g from ₹10 to ₹500?');
    expect(setPrice).not.toHaveBeenCalled();
    expect(voice().priceConfirm).toMatchObject({ shop_product_id: 'parle', old_price_paise: 1000, price_paise: 50000 });
    expect(voice().feedback?.text).toContain('Change Parle-G Biscuits 130 g from ₹10 to ₹500?');
    await voice().answerPrice(true);
    expect(setPrice).toHaveBeenCalledTimes(1);
    expect(voice().feedback?.text).toContain('MRP');
  });
});

describe('6: billing expired stock', () => {
  beforeEach(() => vi.setSystemTime(new Date('2026-12-12T06:00:00Z')));
  afterEach(() => setOwnerStockLevels({}));
  const paneer = item('paneer', 'Amul Fresh Paneer 200 g', 8700, 200, 'g');
  const load = () => {
    const index = new Map([...ITEMS, paneer].map((c) => [c.shop_product_id, c]));
    useOwnerCatalogue.setState({ items: [...ITEMS, paneer], index, ready: Promise.resolve(index) } as never);
  };

  // Only expired stock = no usable stock: the line is not added (out-of-stock guard).
  it('only expired stock: not added, "no stock" is shown and spoken instead of the echo', async () => {
    load();
    setOwnerStockLevels({ paneer: { stock: 37, expires_on: '2026-12-10', expiry_qty: 37, next_expires_on: null } });
    await say([add('paneer', 1)], 'Bill 1, 1 item, ₹87');
    expect(lines()).toEqual([]);
    expect(voice().feedback?.text).toBe('Amul Fresh Paneer 200 g: no stock. Not added to the bill.');
    expect(speak.mock.calls.at(-1)?.[0]).toContain('no stock');
  });

  it('part of it good: says how much; enough good stock: nothing', async () => {
    load();
    setOwnerStockLevels({ paneer: { stock: 37, expires_on: '2026-12-10', expiry_qty: 34, next_expires_on: '2027-03-12' } });
    await say([add('paneer', 3)], 'Bill 1, 1 item, ₹261');
    expect(voice().feedback?.text).toBe('Bill 1, 1 item, ₹261');
    await say([add('paneer', 2)], 'Bill 1, 1 item, ₹435');
    expect(voice().feedback?.text).toMatch(/Amul Fresh Paneer 200 g: only 3 \S+ not expired/);
  });

  it('only expired stock with a close: nothing is billed, nothing is closed', async () => {
    load();
    setOwnerStockLevels({ paneer: { stock: 37, expires_on: '2026-12-10', expiry_qty: 37, next_expires_on: null } });
    await say([add('paneer', 1), { type: 'close_bill', bill_no: 1 }]);
    expect(lines()).toEqual([]);
    expect(voice().feedback?.text).toMatch(/Amul Fresh Paneer 200 g: no stock/);
  });
});

describe('8: the total, and what is expiring', () => {
  it('"total evlo" speaks the open bill, changes nothing', async () => {
    await say([add('surf', 1), add('parle', 3)]);
    await say([{ type: 'bill_total' }], 'Bill 1, 2 items, ₹90', 'total evlo');
    expect(voice().feedback?.text).toBe('Bill 1, 2 items, ₹90');
    expect(voice().clarifications).toEqual([]);
    expect(lines()).toEqual(['surf', 'parle']);
  });
  it('after "Bill 1 close" it reads the bill on the payment sheet, not an empty one', async () => {
    await say([add('surf', 1), add('parle', 3)]);
    await say([{ type: 'close_bill', bill_no: 1 }], 'Bill 1 closed, ₹90');
    await say([{ type: 'bill_total' }], 'Bill 1, empty', 'kitna hua');
    expect(voice().feedback?.text).toBe('Bill 1: ₹90');
  });
  it('"enna expire aagudhu": expired first, then expiring soon', async () => {
    const expiring = [
      { shop_product_id: 'p', name: 'Amul Fresh Paneer 200 g', qty: 37, unit: 'pcs', expiry: '2026-12-10', days_left: -2 },
      { shop_product_id: 'm', name: 'Aavin Milk 500 ml', qty: 6, unit: 'pcs', expiry: '2026-12-13', days_left: 1 },
    ];
    invokeVoice.mockResolvedValue({ transcript: 'x', language: 'en-IN', intents: [{ type: 'query_expiring' }], echo_text: 'e', model: null, fast_path: true, timings: {}, resolved: { stock_answers: [], expiring } });
    await voice().sendText('enna expire aagudhu');
    expect(voice().feedback?.text).toBe('Already expired: Amul Fresh Paneer 37 packs. Expiring soon: Aavin Milk 6 packs tomorrow.');
    setUiLanguage('ta');
    await voice().sendText('enna expire aagudhu');
    expect(voice().feedback?.text).toMatch(/^ஏற்கனவே காலாவதி ஆனது: .*சீக்கிரம் காலாவதி ஆகும்: /);
    setUiLanguage('hi');
    await voice().sendText('enna expire aagudhu');
    expect(voice().feedback?.text).toMatch(/^एक्सपायर हो चुके: .*जल्द एक्सपायर होंगे: /);
  });
});

describe('out-of-stock guard: tap to add (Add item search)', () => {
  afterEach(() => setOwnerStockLevels({}));
  it('an item with no stock is not added; the feedback line says so', () => {
    setOwnerStockLevels({ maggi: { stock: 0 } });
    applyTapIntents([{ type: 'add_items', items: [{ shop_product_id: 'maggi', qty: 1, unit: 'g', spoken: 'Maggi', confidence: 1 }] }]);
    expect(lines()).toEqual([]);
    expect(voice().feedback).toMatchObject({ kind: 'error', text: 'Maggi 70 g: no stock. Not added to the bill.' });
    applyTapIntents([{ type: 'add_items', items: [{ shop_product_id: 'surf', qty: 1, unit: 'g', spoken: 'Surf', confidence: 1 }] }]);
    expect(lines()).toEqual(['surf']);
  });
});
