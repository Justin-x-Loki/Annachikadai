// Finale fix 5: a rate change reaches open bills, the spoken close total and the QR amount, so they
// match what close_bill (which prices from the database) returns; a different total is said.
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage } from '@/lib/i18n.ts';

import { repriceBills } from '../applyIntents.ts';
import { useBillStore } from '../billStore.ts';
import { useCloseFlow, VOICE_CLOSE_UNDO_MS } from '../closeFlow.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());
const setPrice = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());
const closeBill = vi.hoisted(() => vi.fn());
const markBillPaid = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid, closeBill, getBriefing: vi.fn(), getCatalogue, createProduct: vi.fn(), setPrice, getExpiring: vi.fn() }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio: vi.fn(), ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: 's@upi' } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel: vi.fn() }) }));

const { useOwnerVoice } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');

const item = (id: string, name: string, price_paise: number) => ({ shop_product_id: id, product_id: `p-${id}`, name, brand: null, category: 'x', pack_size: null, unit: 'pcs' as const, is_loose: false, price_paise, mrp_paise: 9000, stock: 50, reorder_level: 1, gtin: null });
/** Counts over the whole file: two tests in the same millisecond must not get the same bill id. */
let n = 0;
/** The database: what set_price writes, getCatalogue reads and close_bill charges. */
let db: ReturnType<typeof item>[];
const price = (id: string) => db.find((c) => c.shop_product_id === id)!.price_paise;
const write = (id: string, paise: number) => {
  db = db.map((c) => (c.shop_product_id === id ? { ...c, price_paise: paise } : c));
};
const add = (id: string, qty: number) => ({ type: 'add_items', bill_no: 1, items: [{ shop_product_id: id, qty, unit: 'pcs', spoken: id, confidence: 1 }] });
const rate = (paise: number) => ({ type: 'set_price', shop_product_id: 'surf', price_paise: paise });
const close = { type: 'close_bill', bill_no: 1 };
const say = async (intents: unknown[]) => {
  invokeVoice.mockResolvedValue({ transcript: 'x', language: 'en-IN', intents, echo_text: 'echo', model: null, fast_path: true, timings: {} } as unknown as VoiceResponse);
  await useOwnerVoice.getState().sendText('x');
};
const total = (n: 1 | 2 = 1) => (useBillStore.getState().bills[n]?.lines ?? []).reduce((s, l) => s + l.amount_paise, 0);
const sheetTotal = () => useCloseFlow.getState().bill?.lines.reduce((s, l) => s + l.amount_paise, 0);
const spoken = () => speak.mock.calls.map((c) => c[0] as string);

beforeEach(() => {
  vi.useFakeTimers();
  for (const m of [invokeVoice, speak, setPrice, getCatalogue, closeBill, markBillPaid]) m.mockReset();
  db = [item('surf', 'Surf', 5800), item('parle', 'Parle-G', 1000)];
  getCatalogue.mockImplementation(async () => db);
  setPrice.mockImplementation(async ({ p_shop_product_id: id, p_price_paise: paise }: { p_shop_product_id: string; p_price_paise: number }) => {
    const old = price(id);
    write(id, paise);
    return { shop_product_id: id, price_paise: paise, old_price_paise: old, mrp_paise: 9000, above_mrp: false };
  });
  closeBill.mockImplementation(async ({ p_lines }: { p_lines: { shop_product_id: string; qty: number }[] }) => ({
    bill_id: `b${Date.now()}-${++n}`, shop_id: 'shop', bill_no: 1, lines: [], created_at: '2026-12-12T05:00:00Z', created: true,
    total_paise: p_lines.reduce((s, l) => s + l.qty * price(l.shop_product_id), 0),
  }));
  markBillPaid.mockResolvedValue({});
  useCloseFlow.getState().dismiss();
  useBillStore.setState({ bills: {}, active: null, history: [] });
  const index = new Map(db.map((c) => [c.shop_product_id, c]));
  useOwnerCatalogue.setState({ shopId: 'shop', items: db, index, ready: Promise.resolve(index) } as never);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false });
  setUiLanguage('en');
});
afterEach(() => {
  useCloseFlow.getState().dismiss();
  vi.useRealTimers();
});

describe('a rate changed on this device', () => {
  it('"2 Surf", "Surf rate 62": the open bill, the spoken close total, the QR and the server agree', async () => {
    await say([add('surf', 2), add('parle', 1)]);
    expect(total()).toBe(12600);
    await say([rate(6200)]);
    expect(total()).toBe(13400);
    await say([close]);
    expect(spoken().at(-1)).toContain('₹134');
    expect(sheetTotal()).toBe(13400);
    await vi.advanceTimersByTimeAsync(VOICE_CLOSE_UNDO_MS);
    expect(useCloseFlow.getState().result?.total_paise).toBe(13400);
    expect(spoken().join('\n')).not.toContain('New total');
  });

  it('the rate, a line and the close in one sentence', async () => {
    await say([add('surf', 1)]);
    await say([rate(6200), add('surf', 1), close]);
    expect(spoken().at(-1)).toContain('₹124');
  });

  it('Undo of the rate puts the open bill back; Undo of a bill edit never brings an old rate back', async () => {
    await say([add('surf', 2)]);
    await say([rate(6200)]);
    await useOwnerVoice.getState().runUndo();
    expect(total()).toBe(11600);
    await say([add('parle', 1)]);
    await say([rate(6200)]);
    useBillStore.getState().undo();
    expect(total()).toBe(12400);
  });
});

describe('a rate changed on another device', () => {
  it('reaches open bills with the next catalogue load, and adds nothing to the undo stack', async () => {
    await say([add('surf', 2)]);
    const steps = useBillStore.getState().history.length;
    write('surf', 6200);
    await useOwnerCatalogue.getState().reload();
    expect(total()).toBe(12400);
    expect(useBillStore.getState().history).toHaveLength(steps);
  });

  it('during the countdown: the sheet (QR) follows, and the new total is said once at the close', async () => {
    await say([add('surf', 2)]);
    await say([close]);
    expect(spoken().at(-1)).toContain('₹116');
    write('surf', 6200);
    useOwnerCatalogue.getState().priceChanged('surf', 6200);
    expect(sheetTotal()).toBe(12400);
    await vi.advanceTimersByTimeAsync(VOICE_CLOSE_UNDO_MS);
    expect(spoken().filter((x) => x === 'New total for Bill 1: ₹124')).toHaveLength(1);
    expect(useOwnerVoice.getState().feedback?.text).toBe('New total for Bill 1: ₹124');
  });

  it.each([['en', 'New total for Bill 1: ₹124'], ['ta', 'பில் 1 புது மொத்தம்: ₹124'], ['hi', 'बिल 1 का नया कुल: ₹124']] as const)('not seen here at all (%s): "cash" during the countdown says the new total in the same reply', async (lang, line) => {
    setUiLanguage(lang);
    await say([add('surf', 2)]);
    await say([close]);
    write('surf', 6200);
    speak.mockReset();
    await say([{ type: 'mark_paid', mode: 'cash' }]);
    expect(spoken()).toHaveLength(1);
    expect(spoken()[0]).toContain(line);
    expect(useCloseFlow.getState().phase).toBe('paid');
  });
});

describe('order bills and the pure function', () => {
  it('a picked-up order shows what close_bill will charge', () => {
    useBillStore.getState().loadOrderIntoNewBill({ id: 'o1', order_code: '4821', items: [{ shop_product_id: 'surf', name: 'Surf', qty: 2, unit: 'pcs', rate_paise: 5000, amount_paise: 10000 }] } as never);
    expect(total()).toBe(11600);
  });

  it('same rates or unknown items: the same object back', () => {
    const line = { line_id: 'l', shop_product_id: 'x', name: 'X', qty: 2.5, unit: 'kg', rate_paise: 4400, amount_paise: 11000, confidence: 1, uncertain: false };
    const state = { bills: { 1: { bill_no: 1, lines: [line] } }, active: 1 } as never;
    expect(repriceBills(state, new Map())).toBe(state);
    expect(repriceBills(state, new Map([['x', { price_paise: 4400 }]]) as never)).toBe(state);
    expect(repriceBills(state, new Map([['x', { price_paise: 4450 }]]) as never).bills[1]!.lines[0]).toMatchObject({ rate_paise: 4450, amount_paise: 11125, qty: 2.5 });
  });
});

describe('priceChanged', () => {
  it('a fetch under way that read the old rate does not put it back', async () => {
    await say([add('surf', 2)]);
    let answer: (rows: unknown[]) => void = () => undefined;
    getCatalogue.mockImplementationOnce(() => new Promise((res) => (answer = res)));
    const old = db;
    void useOwnerCatalogue.getState().reload();
    write('surf', 6200);
    useOwnerCatalogue.getState().priceChanged('surf', 6200);
    answer(old);
    await vi.advanceTimersByTimeAsync(0);
    expect(useOwnerCatalogue.getState().index.get('surf')?.price_paise).toBe(6200);
    expect(total()).toBe(12400);
  });
});
