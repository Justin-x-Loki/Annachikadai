// Scan-fix: while the "Scan item" sheet is open every request says so (context.mode 'scan') and the
// app never applies a bill intent, whatever the server sends (an old deployed function has no scan
// mode). The two real transcripts from the webcam test are replayed as an old server answered them.
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage, t } from '@/lib/i18n.ts';

import { useBillStore } from '../billStore.ts';
import { dropHandsFreeUtterance, scanPausePlan } from '../handsFree.ts';
import { scanQtyQuestion, scanSafeIntents } from '../voiceActions.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const invokeVoiceAudio = vi.hoisted(() => vi.fn());
const receiveStock = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue, createProduct: vi.fn(), setPrice: vi.fn(), getExpiring: vi.fn(), setProductGtin: vi.fn() }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio, ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak: vi.fn(), cancel: vi.fn() }) }));
vi.mock('../stock.ts', async (orig) => ({ ...(await orig<typeof import('../stock.ts')>()), receiveStock, removeStock: vi.fn() }));

const { useOwnerVoice, ownerVoiceRequest } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');
const { useOwnerUi } = await import('../ownerUi.ts');

const parle = { shop_product_id: 'parle', product_id: 'p1', name: 'Parle-G Biscuits 130 g', brand: 'Parle', category: 'x', pack_size: 130, unit: 'pcs' as const, is_loose: false, price_paise: 1000, mrp_paise: 1000, stock: 20, reorder_level: 2 };
const surf = { ...parle, shop_product_id: 'surf', product_id: 'p2', name: 'Surf Excel 500 g', price_paise: 6000 };
const reply = (intents: unknown[], transcript = 'x', echo = 'Bill 1, 2 items'): VoiceResponse =>
  ({ transcript, language: 'en-IN', intents, echo_text: echo, model: 'm', fast_path: false, timings: {} }) as unknown as VoiceResponse;
const addItems = (items: [string, number][]) => ({ type: 'add_items', items: items.map(([id, qty]) => ({ shop_product_id: id, qty, unit: 'pcs', spoken: id, confidence: 0.9 })) });

beforeEach(() => {
  for (const m of [invokeVoice, invokeVoiceAudio, receiveStock, getCatalogue]) m.mockReset();
  getCatalogue.mockResolvedValue([parle, surf]);
  const index = new Map([[parle.shop_product_id, parle], [surf.shop_product_id, surf]]);
  useOwnerCatalogue.setState({ shopId: 'shop', items: [parle, surf], index, ready: Promise.resolve(index) } as never);
  useBillStore.setState({ bills: { 1: { bill_no: 1, lines: [] } }, active: 1, history: [] } as never);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false });
  useOwnerUi.setState({ scanOpen: false });
  setUiLanguage('en');
});

const lines = () => (useBillStore.getState().bills[1]?.lines ?? []).length;

describe('scan context on the request', () => {
  it('context.mode is "scan" only while the sheet is open', () => {
    expect(ownerVoiceRequest().context?.mode).toBeUndefined();
    useOwnerUi.setState({ scanOpen: true });
    expect(ownerVoiceRequest().context?.mode).toBe('scan');
  });
});

describe('client guard: an old server answers the real transcripts with add_items', () => {
  it('"Parle-G fifty fifty and surpa." -> nothing lands on the bill, and the owner is told why', async () => {
    useOwnerUi.setState({ scanOpen: true });
    invokeVoice.mockResolvedValue(reply([addItems([['parle', 50], ['surf', 1]])], 'Parle-G fifty fifty and surpa.'));
    await useOwnerVoice.getState().sendText('Parle-G fifty fifty and surpa.');
    expect(invokeVoice.mock.calls[0]![0].context.mode).toBe('scan');
    expect(lines()).toBe(0);
    expect(useOwnerVoice.getState().feedback?.text).toBe(t('scan.billBlocked'));
    expect(useOwnerVoice.getState().lastAction).toBeNull();
  });

  it('"Parle-G, Parle-G, ninety rupees, ten." with a close and a payment too -> all ignored', async () => {
    useOwnerUi.setState({ scanOpen: true });
    invokeVoice.mockResolvedValue(reply([addItems([['parle', 1], ['parle', 1]]), { type: 'close_bill', bill_no: 1 }, { type: 'mark_paid', mode: 'cash' }]));
    await useOwnerVoice.getState().sendText('Parle-G, Parle-G, ninety rupees, ten.');
    expect(lines()).toBe(0);
    expect(useOwnerVoice.getState().feedback?.text).toContain(t('scan.billBlocked'));
  });

  it('the stock part of a mixed reply is still applied, with the notice', async () => {
    useOwnerUi.setState({ scanOpen: true });
    receiveStock.mockResolvedValue({ shop_product_id: 'parle', name: parle.name, stock: 30, delta: 10, type: 'receipt', movement_id: 'm' });
    invokeVoice.mockResolvedValue(reply([addItems([['surf', 1]]), { type: 'receive_stock', items: [{ shop_product_id: 'parle', qty: 10 }] }]));
    await useOwnerVoice.getState().sendText('x');
    expect(receiveStock).toHaveBeenCalledWith('parle', 10, expect.any(String), undefined);
    expect(lines()).toBe(0);
    expect(useOwnerVoice.getState().feedback?.text).toContain(t('scan.billBlocked'));
  });

  it('with the sheet closed the same reply is a normal bill edit (the guard is scan-only)', async () => {
    invokeVoice.mockResolvedValue(reply([addItems([['parle', 2]])]));
    await useOwnerVoice.getState().sendText('2 Parle-G');
    expect(lines()).toBe(1);
  });

  it('a one-item "How many came in?" opens the quantity chips in the sheet', async () => {
    useOwnerUi.setState({ scanOpen: true });
    invokeVoice.mockResolvedValue(reply([{ type: 'ask_clarification', question: 'How many came in?', options: [{ shop_product_id: 'parle', label: 'Parle-G' }], spoken_phrase: 'Parle-G', then: 'receive_stock' }], 'Parle-G', 'How many came in?'));
    await useOwnerVoice.getState().sendText('Parle-G');
    expect(useOwnerVoice.getState().qtyPrompt).toMatchObject({ shop_product_id: 'parle' });
    expect(useOwnerVoice.getState().clarifications).toEqual([]);
  });
});

describe('scan follow-up: the question on screen rides along as context.pending', () => {
  const GTIN = '4291261907085';
  const which = { type: 'ask_clarification' as const, question: 'Which item is it?', options: [{ shop_product_id: 'surf', label: 'Surf' }, { shop_product_id: 'parle', label: 'Parle-G' }], spoken_phrase: 'Ten', then: 'receive_stock' as const, qty: 10, gtin: GTIN };

  it('qtyPrompt -> pending.qty_for; first receive question -> pending.which (ids in chip order, qty, gtin); only in the sheet', () => {
    useOwnerVoice.setState({ qtyPrompt: { shop_product_id: 'parle', label: 'Parle-G', expiry: '2027-01-31', gtin: GTIN }, clarifications: [which] });
    expect(ownerVoiceRequest().context?.pending).toBeUndefined();
    useOwnerUi.setState({ scanOpen: true });
    expect(ownerVoiceRequest().context?.pending).toEqual({
      qty_for: { shop_product_id: 'parle', gtin: GTIN, expiry: '2027-01-31' },
      which: { options: ['surf', 'parle'], qty: 10, gtin: GTIN },
    });
    useOwnerVoice.setState({ qtyPrompt: null, clarifications: [{ ...which, then: 'query_stock' }] });
    expect(ownerVoiceRequest().context?.pending).toBeUndefined();
  });

  it('the spoken answer is sent with pending, and the receipt clears the question; the barcode is offered to save', async () => {
    useOwnerUi.setState({ scanOpen: true });
    useOwnerVoice.setState({ clarifications: [which] });
    receiveStock.mockResolvedValue({ shop_product_id: 'parle', name: parle.name, stock: 30, delta: 10, type: 'receipt', movement_id: 'm' });
    invokeVoice.mockResolvedValue(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'parle', qty: 10, gtin: GTIN }] }], 'Parle-G.', 'Stock in: 10 × Parle-G'));
    await useOwnerVoice.getState().sendText('Parle-G.');
    expect(invokeVoice.mock.calls[0]![0].context.pending).toEqual({ which: { options: ['surf', 'parle'], qty: 10, gtin: GTIN } });
    expect(receiveStock).toHaveBeenCalledWith('parle', 10, expect.any(String), undefined);
    expect(useOwnerVoice.getState().clarifications).toEqual([]);
    expect(useOwnerVoice.getState().qtyPrompt).toBeNull();
    expect(useOwnerVoice.getState().learnBarcode).toMatchObject({ shop_product_id: 'parle', gtin: GTIN });
  });

  it('answering "How many came in?" by voice clears the quantity chips', async () => {
    useOwnerUi.setState({ scanOpen: true });
    useOwnerVoice.setState({ qtyPrompt: { shop_product_id: 'parle', label: 'Parle-G' } });
    receiveStock.mockResolvedValue({ shop_product_id: 'parle', name: parle.name, stock: 45, delta: 25, type: 'receipt', movement_id: 'm' });
    invokeVoice.mockResolvedValue(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'parle', qty: 25 }] }], 'Twenty five.', 'Stock in: 25 × Parle-G'));
    await useOwnerVoice.getState().sendText('Twenty five.');
    expect(invokeVoice.mock.calls[0]![0].context.pending).toEqual({ qty_for: { shop_product_id: 'parle' } });
    expect(receiveStock).toHaveBeenCalledWith('parle', 25, expect.any(String), undefined);
    expect(useOwnerVoice.getState().qtyPrompt).toBeNull();
  });

  it('chips still work as before (a tapped chip with the question\'s qty receives it)', async () => {
    useOwnerUi.setState({ scanOpen: true });
    useOwnerVoice.setState({ clarifications: [which] });
    receiveStock.mockResolvedValue({ shop_product_id: 'surf', name: surf.name, stock: 30, delta: 10, type: 'receipt', movement_id: 'm' });
    await useOwnerVoice.getState().pickChip(0, 'surf');
    expect(receiveStock).toHaveBeenCalledWith('surf', 10, expect.any(String), undefined);
    expect(useOwnerVoice.getState().clarifications).toEqual([]);
  });
});

describe('pure pieces', () => {
  it('scanSafeIntents', () => {
    const r = scanSafeIntents([
      addItems([['a', 1]]) as never,
      { type: 'switch_bill', bill_no: 2 },
      { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: 's', then: 'add_items', bill_no: 1 },
      { type: 'set_price', shop_product_id: 'a', price_paise: 900 },
    ]);
    expect(r.blocked).toEqual(['add_items', 'switch_bill']);
    expect(r.intents).toEqual([
      { type: 'ask_clarification', question: 'q', options: [], spoken_phrase: 's', then: 'receive_stock' },
      { type: 'set_price', shop_product_id: 'a', price_paise: 900 },
    ]);
  });

  it('scanQtyQuestion only for one single-option receive question without a qty', () => {
    const q = { type: 'ask_clarification' as const, question: 'q', options: [{ shop_product_id: 'a', label: 'A' }], spoken_phrase: '', then: 'receive_stock' as const };
    expect(scanQtyQuestion([q])).toEqual({ shop_product_id: 'a' });
    expect(scanQtyQuestion([{ ...q, qty: 300 }])).toBeNull();
    expect(scanQtyQuestion([{ ...q, options: [...q.options, { shop_product_id: 'b', label: 'B' }] }])).toBeNull();
    expect(scanQtyQuestion([q, q])).toBeNull();
  });

  it('hands-free: dropped and paused while the sheet is open, resumed after unless the owner stopped it', () => {
    expect(dropHandsFreeUtterance(null, true)).toBe(true);
    expect(dropHandsFreeUtterance(null, false)).toBe(false);
    expect(scanPausePlan({ scanOpen: true, on: true, pausedByScan: false, userStopped: false })).toBe('pause');
    expect(scanPausePlan({ scanOpen: true, on: false, pausedByScan: false, userStopped: false })).toBeNull();
    expect(scanPausePlan({ scanOpen: false, on: false, pausedByScan: true, userStopped: false })).toBe('resume');
    expect(scanPausePlan({ scanOpen: false, on: false, pausedByScan: true, userStopped: true })).toBeNull();
    expect(scanPausePlan({ scanOpen: false, on: false, pausedByScan: false, userStopped: false })).toBeNull();
  });
});
