// Finale: barcodes in the owner app. The barcode rides along with voice requests while the camera
// sees one; confirming the item (new, alternative, chip, "save barcode") calls the right RPC.
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage } from '@/lib/i18n.ts';
import { liveAgreement, toDetected } from '@/voice/barcodeDetector';
import { clearAttachedImage } from '@/voice/imageAttachment';

import { useBillStore } from '../billStore.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const invokeVoiceAudio = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());
const createProduct = vi.hoisted(() => vi.fn());
const setProductGtin = vi.hoisted(() => vi.fn());
const receiveStock = vi.hoisted(() => vi.fn());
const removeStock = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());
const showToast = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue, createProduct, setPrice: vi.fn(), getExpiring: vi.fn(), setExpiry: vi.fn(), setProductGtin }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio, ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast, hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel: vi.fn() }) }));
vi.mock('../stock.ts', async (orig) => ({ ...(await orig<typeof import('../stock.ts')>()), receiveStock, removeStock }));

const { useOwnerVoice, ownerVoiceRequest, setOwnerBarcodeSource } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');

const GTIN = '8900000000012';
const surf = {
  shop_product_id: 'surf-s', product_id: 'p1', name: 'Surf Excel Easy Wash 500 g', brand: 'Surf Excel', category: 'x',
  pack_size: 500, unit: 'pcs' as const, is_loose: false, price_paise: 6000, mrp_paise: 6000, stock: 13, reorder_level: 2, gtin: null as string | null,
};
const reply = (intents: unknown[], echo = 'echo'): VoiceResponse =>
  ({ transcript: 'idha pathu vandhu iruku', language: 'ta-IN', intents, echo_text: echo, model: null, fast_path: true, timings: {} }) as unknown as VoiceResponse;
const draft = { name: 'Tiger Krunch', brand: 'Britannia', pack: '60 g', is_loose: false, unit: 'g' as const, rate: '10', mrp: '', qty: '6', expiry: '' };
const receipt = (qty: number) => ({ shop_product_id: 'surf-s', name: surf.name, stock: 13 + qty, delta: qty, type: 'receipt', movement_id: 'm' });

function useCatalogue(items: (typeof surf)[]) {
  getCatalogue.mockResolvedValue(items);
  const index = new Map(items.map((i) => [i.shop_product_id, i]));
  useOwnerCatalogue.setState({ shopId: 'shop', items, index, ready: Promise.resolve(index) } as never);
}

beforeEach(() => {
  for (const m of [invokeVoice, invokeVoiceAudio, speak, createProduct, setProductGtin, receiveStock, removeStock, getCatalogue, showToast]) m.mockReset();
  useCatalogue([surf]);
  useBillStore.setState({ bills: {}, active: 1 } as never);
  setOwnerBarcodeSource(null);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false });
  clearAttachedImage();
  setUiLanguage('en');
  setProductGtin.mockResolvedValue({ shop_product_id: 'surf-s', product_id: 'p1', name: surf.name, gtin: GTIN, changed: true });
});

describe('the barcode rides along with voice requests', () => {
  it('only while the camera reports one', async () => {
    expect('barcode' in ownerVoiceRequest()).toBe(false);
    let seen: string | null = GTIN;
    setOwnerBarcodeSource(() => seen);
    expect(ownerVoiceRequest().barcode).toBe(GTIN);
    invokeVoice.mockResolvedValue(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10 }] }]));
    receiveStock.mockResolvedValue(receipt(10));
    await useOwnerVoice.getState().sendText('idha pathu vandhu iruku');
    expect(invokeVoice.mock.calls[0]![0]).toMatchObject({ barcode: GTIN, text: 'idha pathu vandhu iruku' });
    seen = null;
    expect('barcode' in ownerVoiceRequest()).toBe(false);
    setOwnerBarcodeSource(null);
    expect('barcode' in ownerVoiceRequest()).toBe(false);
  });
});

describe('confirm paths teach the catalogue', () => {
  it('new item with a barcode: create_product gets the gtin', async () => {
    invokeVoice.mockResolvedValue(reply([{ type: 'add_product', name: 'Tiger Krunch', brand: 'Britannia', pack_size: 60, unit: 'g', price_paise: 1000, qty: 6, needs_confirm: true, source: 'image', gtin: GTIN }]));
    await useOwnerVoice.getState().sendText('idha add panniko');
    expect(useOwnerVoice.getState().proposal?.gtin).toBe(GTIN);
    createProduct.mockResolvedValue({ shop_product_id: 'new', name: 'Tiger Krunch', stock: 6, created: true });
    await useOwnerVoice.getState().confirmProduct();
    expect(createProduct).toHaveBeenCalledTimes(1);
    expect(createProduct.mock.calls[0]![0]).toMatchObject({ name: 'Tiger Krunch', gtin: GTIN, qty: 6 });
    expect(setProductGtin).not.toHaveBeenCalled();
  });

  it('a barcode conflict does not lose the item: retried once without the gtin, and the owner is told', async () => {
    useOwnerVoice.setState({ proposal: { draft, alternatives: [], source: 'image', gtin: GTIN, key: 1 } });
    createProduct.mockRejectedValueOnce(new Error('this item already has a different barcode (8900000000029)'));
    createProduct.mockResolvedValueOnce({ shop_product_id: 'new', name: 'Tiger Krunch', stock: 6, created: true });
    await useOwnerVoice.getState().confirmProduct();
    expect(createProduct).toHaveBeenCalledTimes(2);
    expect(createProduct.mock.calls[1]![0].gtin).toBeUndefined();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('Barcode not saved'), 'error');
    expect(useOwnerVoice.getState().proposal).toBeNull();
  });

  it('a new item without a barcode never sends one', async () => {
    useOwnerVoice.setState({ proposal: { draft, alternatives: [], source: 'voice', key: 1 } });
    createProduct.mockResolvedValue({ shop_product_id: 'new', name: 'Tiger Krunch', stock: 6, created: true });
    await useOwnerVoice.getState().confirmProduct();
    expect(createProduct.mock.calls[0]![0].gtin).toBeUndefined();
  });

  it('"did you mean" alternative: receives into it, then set_product_gtin on that item', async () => {
    useOwnerVoice.setState({ proposal: { draft: { ...draft, qty: '10' }, alternatives: [{ id: 'surf-s', label: 'Surf 500 g' }], source: 'image', gtin: GTIN, key: 1 } });
    receiveStock.mockResolvedValue(receipt(10));
    await useOwnerVoice.getState().pickAlternative('surf-s');
    expect(receiveStock).toHaveBeenCalledWith('surf-s', 10, expect.any(String), undefined);
    expect(setProductGtin).toHaveBeenCalledWith('surf-s', GTIN);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('Barcode saved'), 'info');
  });

  it('never overwrites: an item that already has another barcode gets no set_product_gtin', async () => {
    useCatalogue([{ ...surf, gtin: '8900000000029' }]);
    useOwnerVoice.setState({ proposal: { draft: { ...draft, qty: '1' }, alternatives: [{ id: 'surf-s', label: 'Surf' }], source: 'image', gtin: GTIN, key: 1 } });
    receiveStock.mockResolvedValue(receipt(1));
    await useOwnerVoice.getState().pickAlternative('surf-s');
    expect(setProductGtin).not.toHaveBeenCalled();
  });

  it('photo-matched receipt of an item without a barcode: "Save barcode" is offered and calls set_product_gtin', async () => {
    invokeVoice.mockResolvedValue(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10, gtin: GTIN }] }]));
    receiveStock.mockResolvedValue(receipt(10));
    await useOwnerVoice.getState().sendText('idha pathu vandhu iruku');
    expect(receiveStock).toHaveBeenCalledWith('surf-s', 10, expect.any(String), undefined);
    expect(setProductGtin).not.toHaveBeenCalled(); // nothing saved without the tap
    expect(useOwnerVoice.getState().learnBarcode).toEqual({ shop_product_id: 'surf-s', name: surf.name, gtin: GTIN });
    await useOwnerVoice.getState().saveBarcode();
    expect(setProductGtin).toHaveBeenCalledWith('surf-s', GTIN);
    expect(useOwnerVoice.getState().learnBarcode).toBeNull();
  });

  it('"which item?" chip for an unknown barcode: the picked item learns it (with and without a quantity)', async () => {
    const clar = { type: 'ask_clarification', question: 'Which item is it?', options: [{ shop_product_id: 'surf-s', label: 'Surf' }], spoken_phrase: 'idha', then: 'receive_stock', gtin: GTIN };
    useOwnerVoice.setState({ clarifications: [{ ...clar, qty: 10 }] as never });
    receiveStock.mockResolvedValue(receipt(10));
    await useOwnerVoice.getState().pickChip(0, 'surf-s');
    expect(receiveStock).toHaveBeenCalledWith('surf-s', 10, expect.any(String), undefined);
    await vi.waitFor(() => expect(setProductGtin).toHaveBeenCalledWith('surf-s', GTIN));

    setProductGtin.mockClear();
    useOwnerVoice.setState({ clarifications: [clar] as never });
    await useOwnerVoice.getState().pickChip(0, 'surf-s');
    expect(useOwnerVoice.getState().qtyPrompt).toMatchObject({ shop_product_id: 'surf-s', gtin: GTIN });
    receiveStock.mockResolvedValue(receipt(5));
    await useOwnerVoice.getState().pickQty(5);
    expect(receiveStock).toHaveBeenLastCalledWith('surf-s', 5, expect.any(String), undefined);
    await vi.waitFor(() => expect(setProductGtin).toHaveBeenCalledWith('surf-s', GTIN));
  });
});

describe('scan and tap, no speech', () => {
  it('tapping the chip of a known item asks "How many came in?"; a quantity chip writes the receipt with Undo', async () => {
    useCatalogue([{ ...surf, gtin: GTIN }]);
    useOwnerVoice.getState().askQty('surf-s');
    expect(useOwnerVoice.getState().qtyPrompt).toEqual({ shop_product_id: 'surf-s', label: surf.name });
    receiveStock.mockResolvedValue(receipt(5));
    await useOwnerVoice.getState().pickQty(5);
    expect(receiveStock).toHaveBeenCalledWith('surf-s', 5, expect.any(String), undefined);
    expect(useOwnerVoice.getState().qtyPrompt).toBeNull();
    expect(useOwnerVoice.getState().undo).not.toBeNull();
    expect(useOwnerVoice.getState().lastAction).toEqual({ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', name: surf.name }] });
    expect(setProductGtin).not.toHaveBeenCalled();
    expect(invokeVoice).not.toHaveBeenCalled();
  });
});

describe('detector results', () => {
  it('EAN / UPC only, check digit validated, canonical digits', () => {
    expect(toDetected('ean_13', '4006381333931')).toEqual({ format: 'ean_13', gtin: '4006381333931' });
    expect(toDetected('upc_a', '036000291452')).toEqual({ format: 'upc_a', gtin: '0036000291452' });
    expect(toDetected('upc_e', '04252614')).toEqual({ format: 'upc_e', gtin: '0042100005264' });
    expect(toDetected('ean_8', '96385074')).toEqual({ format: 'ean_8', gtin: '96385074' });
    expect(toDetected('qr_code', 'upi://pay?pa=x@upi')).toBeNull();
    expect(toDetected('qr_code', '4006381333931')).toBeNull();
    expect(toDetected('ean_13', '4006381333932')).toBeNull();
  });
  it('scan UX: the zxing decoders need 3 agreeing frames, the platform detector 2', () => {
    expect(liveAgreement('zxing-wasm')).toBe(3);
    expect(liveAgreement('zxing')).toBe(3);
    expect(liveAgreement('injected')).toBe(3);
    expect(liveAgreement('native')).toBe(2);
  });
});
