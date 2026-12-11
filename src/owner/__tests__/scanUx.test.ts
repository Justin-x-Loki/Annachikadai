// Scan UX (webcam test): the chip shows the whole barcode and what to do next, the sheet's result line
// says whether a receipt matched an item or a new item was created (and whether a barcode was saved),
// a voice-named new item keeps the barcode on screen, and tapping the "not linked" chip opens the
// existing new-item card with the barcode. Server, STT and Supabase are mocked.
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DICTIONARIES, setUiLanguage, t, UI_LANGUAGES } from '@/lib/i18n.ts';

import { useBillStore } from '../billStore.ts';
import { createdText, groupGtin, matchedText } from '../scanText.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const createProduct = vi.hoisted(() => vi.fn());
const setProductGtin = vi.hoisted(() => vi.fn());
const receiveStock = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());
const showToast = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue, createProduct, setPrice: vi.fn(), getExpiring: vi.fn(), setExpiry: vi.fn(), setProductGtin }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio: vi.fn(), ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast, hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak: vi.fn(), cancel: vi.fn() }) }));
vi.mock('../stock.ts', async (orig) => ({ ...(await orig<typeof import('../stock.ts')>()), receiveStock, removeStock: vi.fn() }));

const { useOwnerVoice, setOwnerBarcodeSource } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');
const { useOwnerUi } = await import('../ownerUi.ts');

/** The real pack's code from the webcam test. */
const GTIN = '6291007901085';
const bikis = {
  shop_product_id: 'bikis', product_id: 'p1', name: 'Britannia Milk Bikis 100 g', brand: 'Britannia', category: 'x',
  pack_size: 100, unit: 'pcs' as const, is_loose: false, price_paise: 1000, mrp_paise: 1000, stock: 24, reorder_level: 2, gtin: null as string | null,
};
const reply = (intents: unknown[], echo = 'echo', transcript = 'pathu'): VoiceResponse =>
  ({ transcript, language: 'ta-IN', intents, echo_text: echo, model: null, fast_path: true, timings: {} }) as unknown as VoiceResponse;
const created = (over: Record<string, unknown> = {}) => ({ shop_product_id: 'new', name: 'Britannia 50-50', stock: 10, unit: 'pcs', is_loose: false, created: true, gtin: GTIN, gtin_saved: true, ...over });
const add5050 = { type: 'add_product', name: 'Britannia 50-50', brand: 'Britannia', is_loose: false, price_paise: 1000, mrp_paise: null, qty: 10, expiry: null, needs_confirm: true, source: 'voice', gtin: GTIN };
const typed = { name: 'Britannia 50-50', brand: 'Britannia', pack_size: 62, unit: 'g' as const, is_loose: false, price_paise: 1000, qty: 10 };

beforeEach(() => {
  for (const m of [invokeVoice, createProduct, setProductGtin, receiveStock, getCatalogue, showToast]) m.mockReset();
  getCatalogue.mockResolvedValue([bikis]);
  const index = new Map([[bikis.shop_product_id, bikis]]);
  useOwnerCatalogue.setState({ shopId: 'shop', items: [bikis], index, ready: Promise.resolve(index) } as never);
  useBillStore.setState({ bills: { 1: { bill_no: 1, lines: [] } }, active: 1, history: [] } as never);
  setOwnerBarcodeSource(null);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false });
  useOwnerUi.setState({ scanOpen: true });
  setUiLanguage('en');
});

describe('chip text', () => {
  it('the full barcode, grouped, never truncated', () => {
    expect(groupGtin('6291007901085')).toBe('6 291007 901085');
    expect(groupGtin('96385074')).toBe('9638 5074');
    expect(groupGtin('036000291452')).toBe('0 36000 29145 2');
    expect(groupGtin('12345678901231')).toBe('1 2 345678 901231');
    expect(groupGtin('12345')).toBe('12345');
    expect(groupGtin('6291007901085').replace(/\s/g, '')).toBe('6291007901085');
  });

  it('the English wording', () => {
    expect(t('scan.barcodeCode', { code: groupGtin(GTIN) })).toBe('Barcode 6 291007 901085');
    expect(t('scan.barcodeNew')).toBe('Not linked to any item in your shop yet. Say the item name to link it, or tap to add a new item.');
    expect(t('scan.barcodeKnown', { name: 'Britannia Milk Bikis 100 g' })).toBe('Matched: Britannia Milk Bikis 100 g · tap to add stock');
    expect(t('scan.purpose')).toBe('Receive stock');
  });

  it('every new string exists in en / ta / hi with the same placeholders, and ta / hi are translated', () => {
    const keys = ['scan.purpose', 'scan.barcodeCode', 'scan.barcodeKnown', 'scan.barcodeNew', 'scan.barcodeNewTap', 'scan.resultMatched', 'scan.resultNew', 'scan.resultExists', 'scan.resultBarcodeSaved', 'confirm.barcode', 'dock.scan', 'dock.scanA11y'] as const;
    const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of keys) {
      for (const lang of UI_LANGUAGES) {
        expect(DICTIONARIES[lang][k], `${lang} ${k}`).toBeTruthy();
        expect(holes(DICTIONARIES[lang][k]), `${lang} ${k}`).toEqual(holes(DICTIONARIES.en[k]));
      }
      expect(DICTIONARIES.ta[k]).not.toBe(DICTIONARIES.en[k]);
      expect(DICTIONARIES.hi[k]).not.toBe(DICTIONARIES.en[k]);
    }
  });
});

describe('result line in the scan sheet', () => {
  it('a receipt that matched an existing item: "Matched: <item>, +10. Stock 34."', async () => {
    receiveStock.mockResolvedValue({ shop_product_id: 'bikis', name: bikis.name, stock: 34, delta: 10, type: 'receipt', movement_id: 'm' });
    invokeVoice.mockResolvedValue(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'bikis', qty: 10 }] }], 'Stock in: 10 × Britannia Milk Bikis 100 g'));
    await useOwnerVoice.getState().sendText('pathu');
    expect(useOwnerVoice.getState().scanResult).toBe('Matched: Britannia Milk Bikis 100 g, +10. Stock 34.');
    // The counter's feedback line is unchanged (the server echo).
    expect(useOwnerVoice.getState().feedback?.text).toBe('Stock in: 10 × Britannia Milk Bikis 100 g');
  });

  it('the same receipt with the sheet closed: no scan line (counter unchanged)', async () => {
    useOwnerUi.setState({ scanOpen: false });
    receiveStock.mockResolvedValue({ shop_product_id: 'bikis', name: bikis.name, stock: 34, delta: 10, type: 'receipt', movement_id: 'm' });
    invokeVoice.mockResolvedValue(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'bikis', qty: 10 }] }], 'Stock in: 10 × Britannia Milk Bikis 100 g'));
    await useOwnerVoice.getState().sendText('pathu Milk Bikis');
    expect(useOwnerVoice.getState().scanResult).toBeNull();
  });

  it('the "How many came in?" chip: the same matched line; a barcode taught after it is added to it', async () => {
    useOwnerVoice.setState({ qtyPrompt: { shop_product_id: 'bikis', label: bikis.name, gtin: GTIN } });
    receiveStock.mockResolvedValue({ shop_product_id: 'bikis', name: bikis.name, stock: 29, delta: 5, type: 'receipt', movement_id: 'm' });
    setProductGtin.mockResolvedValue({ shop_product_id: 'bikis', product_id: 'p1', name: bikis.name, gtin: GTIN, changed: true });
    await useOwnerVoice.getState().pickQty(5);
    await vi.waitFor(() => expect(useOwnerVoice.getState().scanResult).toBe('Matched: Britannia Milk Bikis 100 g, +5. Stock 29. Barcode saved.'));
    expect(showToast).toHaveBeenCalledWith(t('scan.barcodeSaved', { name: bikis.name }), 'info');
  });

  it('a new item created: "New item added: …", and the saved barcode is said in the line and the toast', async () => {
    useOwnerVoice.setState({ proposal: { draft: { name: 'Britannia 50-50', brand: 'Britannia', pack: '62 g', is_loose: false, unit: 'g', rate: '10', mrp: '', qty: '10', expiry: '' }, alternatives: [], source: 'voice', gtin: GTIN, key: 1 } });
    createProduct.mockResolvedValue(created());
    await useOwnerVoice.getState().confirmProduct();
    expect(useOwnerVoice.getState().scanResult).toBe('New item added: Britannia 50-50. Stock 10. Barcode saved.');
    expect(showToast).toHaveBeenCalledWith(t('scan.barcodeSaved', { name: 'Britannia 50-50' }), 'info');
  });

  it('create_product found it already in the shop: "Matched: … no stock added"', () => {
    expect(createdText('Britannia Milk Bikis 100 g', false, '24', false)).toBe('Matched: Britannia Milk Bikis 100 g. It is already in your shop; no stock added.');
  });

  it('a barcode conflict (retried without it): no "Barcode saved"', async () => {
    useOwnerVoice.setState({ proposal: { draft: { name: 'X', brand: '', pack: '1 pcs', is_loose: false, unit: 'pcs', rate: '10', mrp: '', qty: '2', expiry: '' }, alternatives: [], source: 'voice', gtin: GTIN, key: 1 } });
    createProduct.mockRejectedValueOnce(new Error('barcode 6291007901085 already belongs to Surf'));
    createProduct.mockResolvedValueOnce(created({ name: 'X', stock: 2, gtin: null, gtin_saved: false }));
    await useOwnerVoice.getState().confirmProduct();
    expect(useOwnerVoice.getState().scanResult).toBe('New item added: X. Stock 2.');
  });

  it('matchedText joins several receipts; nothing received -> null', () => {
    expect(matchedText([])).toBeNull();
    expect(matchedText([{ name: 'A', qty: '2', stock: '5' }, { name: 'B', qty: '1.5', stock: '3 kg' }])).toBe('Matched: A, +2. Stock 5. Matched: B, +1.5. Stock 3 kg.');
  });
});

describe('a new item named by voice keeps the barcode on screen', () => {
  it('add_product with the server-set gtin: the card has it, Confirm sends it to create_product', async () => {
    setOwnerBarcodeSource(() => GTIN);
    invokeVoice.mockResolvedValue(reply([add5050], 'New item: Britannia 50-50, ₹10, 10 packets. Please confirm', 'pudhu item Britannia 50-50, pathu packet, pathu rubai'));
    await useOwnerVoice.getState().sendText('pudhu item Britannia 50-50, pathu packet, pathu rubai');
    expect(invokeVoice.mock.calls[0]![0]).toMatchObject({ barcode: GTIN, context: { mode: 'scan' } });
    expect(useOwnerVoice.getState().proposal).toMatchObject({ gtin: GTIN, source: 'voice', draft: { name: 'Britannia 50-50', qty: '10', rate: '10' } });
    createProduct.mockResolvedValue(created());
    await useOwnerVoice.getState().confirmProduct(typed);
    expect(createProduct).toHaveBeenCalledTimes(1);
    expect(createProduct.mock.calls[0]![0]).toMatchObject({ name: 'Britannia 50-50', gtin: GTIN, qty: 10 });
  });
});

describe('tap the "not linked" chip: the new-item card with the barcode', () => {
  it('opens an empty card carrying the barcode; Confirm creates the item with it', async () => {
    useOwnerVoice.setState({ qtyPrompt: { shop_product_id: 'bikis', label: 'x' } });
    useOwnerVoice.getState().proposeBarcodeItem(GTIN);
    const p = useOwnerVoice.getState().proposal;
    expect(p).toMatchObject({ gtin: GTIN, fromBarcode: true, alternatives: [] });
    expect(p?.draft).toMatchObject({ name: '', rate: '', qty: '', pack: '' });
    expect(useOwnerVoice.getState().qtyPrompt).toBeNull();
    createProduct.mockResolvedValue(created());
    await useOwnerVoice.getState().confirmProduct(typed);
    expect(createProduct.mock.calls[0]![0]).toMatchObject({ ...typed, gtin: GTIN });
    expect(useOwnerVoice.getState().proposal).toBeNull();
    expect(invokeVoice).not.toHaveBeenCalled();
  });

  it('Confirm with nothing typed asks for the name and creates nothing', async () => {
    useOwnerVoice.getState().proposeBarcodeItem(GTIN);
    await useOwnerVoice.getState().confirmProduct();
    expect(createProduct).not.toHaveBeenCalled();
    expect(useOwnerVoice.getState().feedback?.text).toBe(t('add.needName'));
  });

  it('a spoken "pudhu item …" refills the card; the barcode stays even if it left the camera', async () => {
    useOwnerVoice.getState().proposeBarcodeItem(GTIN);
    const { gtin: _g, ...noGtin } = add5050;
    invokeVoice.mockResolvedValue(reply([noGtin], 'New item: Britannia 50-50. Please confirm'));
    await useOwnerVoice.getState().sendText('pudhu item Britannia 50-50, pathu packet, pathu rubai');
    expect(useOwnerVoice.getState().proposal).toMatchObject({ gtin: GTIN, fromBarcode: true, draft: { name: 'Britannia 50-50' } });
  });

  it('"N rupees" while the card is open fills its rate (existing behaviour)', async () => {
    useOwnerVoice.getState().proposeBarcodeItem(GTIN);
    useOwnerVoice.getState().editProposal({ ...useOwnerVoice.getState().proposal!.draft, name: 'Britannia 50-50' });
    invokeVoice.mockResolvedValue(reply([{ type: 'set_price', price_paise: 1000, applies_to: 'last_item' }], ''));
    await useOwnerVoice.getState().sendText('pathu rubai');
    expect(useOwnerVoice.getState().proposal).toMatchObject({ gtin: GTIN, draft: { rate: '10' } });
  });

  it('does nothing while another card is waiting', () => {
    useOwnerVoice.setState({ proposal: { draft: { name: 'Other', brand: '', pack: '', is_loose: false, unit: 'pcs', rate: '', mrp: '', qty: '', expiry: '' }, alternatives: [], source: 'image', key: 9 } });
    useOwnerVoice.getState().proposeBarcodeItem(GTIN);
    expect(useOwnerVoice.getState().proposal?.draft.name).toBe('Other');
  });
});
