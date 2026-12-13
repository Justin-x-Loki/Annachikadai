// Scan to bill (item B), app side: the camera on the counter opens the sheet with target 'bill'.
// The request says so (context.scan_target), the guard lets a bill line through ONLY for the item the
// scanned barcode maps to in this app's catalogue, "How many?" uses +1 / +2 / … chips and the spoken
// answer (context.pending.qty_for with the item's own barcode), the chip adds 1 with Undo, and the
// result line says "Added to Bill 1: …". The stock sheet is unchanged.
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage, t } from '@/lib/i18n.ts';
import { en } from '@/lib/messages.en.ts';
import { hi } from '@/lib/messages.hi.ts';
import { ta } from '@/lib/messages.ta.ts';

import { useBillStore } from '../billStore.ts';
import { scanQtyQuestion, scanSafeIntents } from '../voiceActions.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const receiveStock = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue, createProduct: vi.fn(), setPrice: vi.fn(), getExpiring: vi.fn(), setProductGtin: vi.fn() }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio: vi.fn(), ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak: vi.fn(), cancel: vi.fn() }) }));
vi.mock('../stock.ts', async (orig) => ({ ...(await orig<typeof import('../stock.ts')>()), receiveStock, removeStock: vi.fn() }));

const { useOwnerVoice, ownerVoiceRequest, scanBillItemId, setOwnerBarcodeSource } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');
const { useOwnerUi } = await import('../ownerUi.ts');

const PARLE_CODE = '8900000000029';
const parle = { shop_product_id: 'parle', product_id: 'p1', name: 'Parle-G Biscuits 130 g', brand: 'Parle', category: 'x', pack_size: 130, unit: 'pcs' as const, is_loose: false, price_paise: 1000, mrp_paise: 1000, stock: 20, reorder_level: 2, gtin: PARLE_CODE };
const surf: Omit<typeof parle, 'gtin'> & { gtin?: string } = { ...parle, shop_product_id: 'surf', product_id: 'p2', name: 'Surf Excel 500 g', price_paise: 6000, gtin: undefined };
const index = new Map<string, typeof surf>([[parle.shop_product_id, parle], [surf.shop_product_id, surf]]);
const reply = (intents: unknown[], transcript = 'x', echo = 'Bill 1, 1 item'): VoiceResponse =>
  ({ transcript, language: 'en-IN', intents, echo_text: echo, model: null, fast_path: true, timings: {} }) as unknown as VoiceResponse;
const addItems = (items: [string, number][], bill?: number) => ({ type: 'add_items', ...(bill ? { bill_no: bill } : {}), items: items.map(([id, qty]) => ({ shop_product_id: id, qty, unit: 'pcs', spoken: id, confidence: 1 })) });
const howMany = (id: string, bill?: number) => ({ type: 'ask_clarification', question: 'How many?', options: [{ shop_product_id: id, label: id }], spoken_phrase: 'x', then: 'add_items', ...(bill ? { bill_no: bill } : {}) });

let barcode: string | null = null;

beforeEach(() => {
  for (const m of [invokeVoice, receiveStock, getCatalogue]) m.mockReset();
  getCatalogue.mockResolvedValue([parle, surf]);
  useOwnerCatalogue.setState({ shopId: 'shop', items: [parle, surf], index, ready: Promise.resolve(index) } as never);
  useBillStore.setState({ bills: { 1: { bill_no: 1, lines: [] } }, active: 1, history: [] } as never);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false, qtyPrompt: null });
  useOwnerUi.setState({ scanOpen: true, scanTarget: 'bill' });
  barcode = null;
  setOwnerBarcodeSource(() => barcode);
  setUiLanguage('en');
});

const lines = (n = 1) => useBillStore.getState().bills[n as 1]?.lines ?? [];

describe('guard (scanSafeIntents, target bill)', () => {
  it('add_items / switch_bill only when every line is the scanned item', () => {
    const ok = scanSafeIntents([{ type: 'switch_bill', bill_no: 2 }, addItems([['parle', 10]])] as never, { target: 'bill', billItemId: 'parle' });
    expect(ok.blocked).toEqual([]);
    expect(ok.intents).toHaveLength(2);
    for (const [intents, id] of [
      [[addItems([['surf', 10]])], 'parle'],
      [[addItems([['parle', 10], ['surf', 1]])], 'parle'],
      [[{ type: 'switch_bill', bill_no: 2 }, addItems([['parle', 1]])], null],
      [[addItems([['parle', 1]])], null],
    ] as const) {
      const r = scanSafeIntents(intents as never, { target: 'bill', billItemId: id });
      expect(r.intents.filter((i) => i.type === 'add_items' || i.type === 'switch_bill')).toEqual([]);
      expect(r.blocked.length).toBeGreaterThan(0);
    }
  });

  it('a lone switch_bill is not a line of the scanned item: blocked', () => {
    expect(scanSafeIntents([{ type: 'switch_bill', bill_no: 2 }] as never, { target: 'bill', billItemId: 'parle' }).blocked).toEqual(['switch_bill']);
  });

  it('stock writes and bill commands never pass in the bill sheet; questions keep then add_items', () => {
    const r = scanSafeIntents([
      { type: 'receive_stock', items: [{ shop_product_id: 'parle', qty: 1 }] },
      { type: 'set_price', shop_product_id: 'parle', price_paise: 1000 },
      { type: 'add_product', name: 'x', needs_confirm: true },
      { type: 'close_bill' },
      { type: 'mark_paid', mode: 'cash' },
      howMany('parle'),
    ] as never, { target: 'bill', billItemId: 'parle' });
    expect(r.blocked).toEqual(['receive_stock', 'set_price', 'add_product', 'close_bill', 'mark_paid']);
    expect(r.intents).toEqual([howMany('parle')]);
  });

  it('the stock sheet is unchanged (add_items blocked, its chips become receipts)', () => {
    const r = scanSafeIntents([addItems([['parle', 1]]), { ...howMany('parle') }] as never);
    expect(r.blocked).toEqual(['add_items']);
    expect(r.intents[0]).toMatchObject({ then: 'receive_stock' });
  });

  it('scanBillItemId: the barcode in view, else a qty question whose own barcode names its item', () => {
    expect(scanBillItemId(PARLE_CODE, null, index)).toBe('parle');
    expect(scanBillItemId('6291007901085', null, index)).toBeNull();
    expect(scanBillItemId(null, { shop_product_id: 'parle', gtin: PARLE_CODE }, index)).toBe('parle');
    expect(scanBillItemId(null, { shop_product_id: 'surf', gtin: PARLE_CODE }, index)).toBeNull();
    expect(scanBillItemId(null, { shop_product_id: 'surf' }, index)).toBeNull();
  });

  it('scanQtyQuestion: bill questions only for the bill sheet', () => {
    expect(scanQtyQuestion([howMany('parle', 2)] as never, 'bill')).toEqual({ shop_product_id: 'parle', bill: { bill_no: 2 } });
    expect(scanQtyQuestion([howMany('parle')] as never, 'stock')).toBeNull();
  });
});

describe('request', () => {
  it('scan_target goes with scan mode; never at the counter', () => {
    expect(ownerVoiceRequest().context).toMatchObject({ mode: 'scan', scan_target: 'bill' });
    useOwnerUi.setState({ scanTarget: 'stock' });
    expect(ownerVoiceRequest().context).toMatchObject({ mode: 'scan', scan_target: 'stock' });
    useOwnerUi.setState({ scanOpen: false });
    expect(ownerVoiceRequest().context?.mode).toBeUndefined();
    expect(ownerVoiceRequest().context).not.toHaveProperty('scan_target');
  });

  it('openScan: the bill page (one Scan button in the dock) opens "bill", the Stock page opens "stock"', async () => {
    useOwnerUi.getState().openScan('bill');
    expect(useOwnerUi.getState().scanTarget).toBe('bill');
    useOwnerUi.getState().openScan();
    expect(useOwnerUi.getState().scanTarget).toBe('stock');
    // Reliability fix 6: every scan entry on the bill page asks for 'bill' (was: More -> Scan item
    // opened the stock sheet from the bill page); the Stock page's stays the default 'stock'.
    const { readFileSync } = await import('node:fs');
    const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
    const counter = src('../../../app/owner/counter.tsx');
    // Finale: the bill page has ONE scan entry, the Scan button in the dock (ScanStockButton); the
    // second one under More was removed, so counter.tsx itself opens no sheet.
    expect(counter.match(/openScan\(([^)]*)\)/g)).toBeNull();
    expect(counter).not.toContain('counter-scan-item');
    expect(src('../ScanStockButton.tsx').match(/openScan\(([^)]*)\)/g)?.every((m) => m === "openScan('bill')")).toBe(true);
    expect(src('../../../app/owner/stock.tsx').match(/openScan\(([^)]*)\)/g)).toEqual(['openScan()']);
  });
});

describe('voice in the bill sheet', () => {
  it('"ten" with Parle-G in view: 10 on Bill 1, Undo, result line', async () => {
    barcode = PARLE_CODE;
    invokeVoice.mockResolvedValue(reply([addItems([['parle', 10]])], 'ten'));
    await useOwnerVoice.getState().sendText('ten');
    expect(invokeVoice.mock.calls[0]![0].barcode).toBe(PARLE_CODE);
    expect(lines()).toMatchObject([{ shop_product_id: 'parle', qty: 10 }]);
    expect(useOwnerVoice.getState().undo).not.toBeNull();
    expect(useOwnerVoice.getState().scanResult).toBe('Added to Bill 1: 10 × Parle-G Biscuits 130 g. ₹100');
  });

  it('a server reply adding ANOTHER item than the scanned one is blocked', async () => {
    barcode = PARLE_CODE;
    invokeVoice.mockResolvedValue(reply([addItems([['surf', 1]])]));
    await useOwnerVoice.getState().sendText('Surf');
    expect(lines()).toEqual([]);
    expect(useOwnerVoice.getState().feedback?.text).toBe(t('scan.billOnlyScanned'));
  });

  it('no barcode in view: any add_items is blocked', async () => {
    invokeVoice.mockResolvedValue(reply([addItems([['parle', 50]])]));
    await useOwnerVoice.getState().sendText('Parle-G fifty');
    expect(lines()).toEqual([]);
  });

  it('"How many?": +1 / +2 chips state, the tap adds to the bill named in the question', async () => {
    barcode = PARLE_CODE;
    useBillStore.setState({ bills: { 1: { bill_no: 1, lines: [] }, 2: { bill_no: 2, lines: [] } }, active: 1 } as never);
    invokeVoice.mockResolvedValue(reply([howMany('parle', 2)]));
    await useOwnerVoice.getState().sendText('bill two');
    expect(useOwnerVoice.getState().qtyPrompt).toMatchObject({ shop_product_id: 'parle', gtin: PARLE_CODE, bill: { bill_no: 2 } });
    expect(useOwnerVoice.getState().clarifications).toEqual([]);
    await useOwnerVoice.getState().pickQty(2);
    expect(lines(2)).toMatchObject([{ shop_product_id: 'parle', qty: 2 }]);
    expect(useOwnerVoice.getState().scanResult).toBe('Added to Bill 2: 2 × Parle-G Biscuits 130 g. ₹20');
    expect(receiveStock).not.toHaveBeenCalled();
  });

  it('the spoken answer: pending.qty_for carries the barcode and the bill; the reply adds even after the code left view', async () => {
    barcode = PARLE_CODE;
    invokeVoice.mockResolvedValue(reply([howMany('parle')]));
    await useOwnerVoice.getState().sendText('add this');
    barcode = null;
    invokeVoice.mockResolvedValue(reply([addItems([['parle', 10]])], 'ten'));
    await useOwnerVoice.getState().sendText('ten');
    expect(invokeVoice.mock.calls[1]![0].context.pending).toEqual({ qty_for: { shop_product_id: 'parle', gtin: PARLE_CODE } });
    expect(lines()).toMatchObject([{ shop_product_id: 'parle', qty: 10 }]);
  });

  it('the chip "tap to add 1 to bill": +1 with Undo, only for the barcode\'s item', async () => {
    await useOwnerVoice.getState().addScannedToBill('parle', PARLE_CODE);
    expect(lines()).toMatchObject([{ shop_product_id: 'parle', qty: 1 }]);
    expect(useOwnerVoice.getState().scanResult).toBe('Added to Bill 1: 1 × Parle-G Biscuits 130 g. ₹10');
    await useOwnerVoice.getState().runUndo();
    expect(lines()).toEqual([]);
    await useOwnerVoice.getState().addScannedToBill('surf', PARLE_CODE);
    expect(lines()).toEqual([]);
  });

  it('the stock sheet keeps its receive chips (+1 / +5 …) and "which" pending', async () => {
    useOwnerUi.setState({ scanTarget: 'stock' });
    invokeVoice.mockResolvedValue(reply([{ ...howMany('parle'), question: 'How many came in?', then: 'receive_stock' }]));
    await useOwnerVoice.getState().sendText('Parle-G');
    expect(useOwnerVoice.getState().qtyPrompt).toMatchObject({ shop_product_id: 'parle' });
    expect(useOwnerVoice.getState().qtyPrompt?.bill).toBeUndefined();
  });
});

describe('strings', () => {
  it('en wording, and every new key translated in ta / hi with the same placeholders', () => {
    expect(en['scan.barcodeKnownBill']).toBe('Matched: {name} · tap to add 1 to bill');
    expect(en['scan.barcodeNewBill']).toBe('Not in your shop yet. Add it from Stock first.');
    expect(en['scan.purposeBill']).toBe('Add to bill');
    const keys = ['scan.purposeBill', 'scan.purposeBillN', 'scan.barcodeKnownBill', 'scan.barcodeTapBill', 'scan.barcodeNewBill', 'scan.resultBill', 'scan.billOnlyScanned', 'scan.howManyBill', 'scan.hintBill', 'dock.scanA11y'] as const;
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of keys) {
      for (const m of [ta, hi]) {
        expect(m[k], k).not.toBe(en[k]);
        expect(ph(m[k]), k).toEqual(ph(en[k]));
      }
    }
  });
});
