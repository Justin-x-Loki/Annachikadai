// Round 4 integration: the owner voice store with the new intents (request fields, confirm card by
// voice, rate confirm, camera photo timeout, reply language).
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage } from '@/lib/i18n.ts';
import { attachImageToNextVoiceRequest, clearAttachedImage } from '@/voice/imageAttachment';

import { useBillStore } from '../billStore.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const invokeVoiceAudio = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());
const createProduct = vi.hoisted(() => vi.fn());
const setPrice = vi.hoisted(() => vi.fn());
const getExpiring = vi.hoisted(() => vi.fn());
const receiveStock = vi.hoisted(() => vi.fn());
const removeStock = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue, createProduct, setPrice, getExpiring }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio, ttsLanguage: (l: string | null) => (l?.startsWith('ta') ? 'ta' : l?.startsWith('hi') ? 'hi' : 'en') }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel: vi.fn() }) }));
vi.mock('../stock.ts', async (orig) => ({ ...(await orig<typeof import('../stock.ts')>()), receiveStock, removeStock }));

const { useOwnerVoice, ownerVoiceRequest, VOICE_IMAGE_TIMEOUT_MS } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');
const { useOwnerUi } = await import('../ownerUi.ts');

const surf = {
  shop_product_id: 'surf-s', product_id: 'p1', name: 'Surf Excel Easy Wash 500 g', brand: 'Surf Excel', category: 'x',
  pack_size: 500, unit: 'pcs' as const, is_loose: false, price_paise: 6000, mrp_paise: 6000, stock: 13, reorder_level: 2,
};
const reply = (intents: unknown[], echo = 'echo', extra: Record<string, unknown> = {}): VoiceResponse =>
  ({ transcript: 'x', language: 'ta-IN', intents, echo_text: echo, model: null, fast_path: true, timings: {}, ...extra }) as unknown as VoiceResponse;
const tiger = { type: 'add_product', name: 'Tiger biscuit', pack_size: 100, unit: 'g', price_paise: 500, qty: 20, needs_confirm: true, source: 'image' };

beforeEach(() => {
  for (const m of [invokeVoice, invokeVoiceAudio, speak, createProduct, setPrice, getExpiring, receiveStock, removeStock, getCatalogue]) m.mockReset();
  getCatalogue.mockResolvedValue([surf]);
  const index = new Map([[surf.shop_product_id, surf]]);
  useOwnerCatalogue.setState({ shopId: 'shop', items: [surf], index, ready: Promise.resolve(index) } as never);
  useBillStore.setState({ bills: {}, active: 1 } as never);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false });
  clearAttachedImage();
  setUiLanguage('en');
});

describe('request fields', () => {
  it('sends ui_language, today and context.last_action', async () => {
    setUiLanguage('ta');
    invokeVoice.mockResolvedValue(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10 }] }]));
    receiveStock.mockResolvedValue({ shop_product_id: 'surf-s', name: surf.name, stock: 23, delta: 10, type: 'receipt', movement_id: 'm' });
    await useOwnerVoice.getState().sendText('maal aaya pathu surf');
    expect(invokeVoice.mock.calls[0]![0]).toMatchObject({ ui_language: 'ta', mode: 'owner', today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(useOwnerVoice.getState().lastAction).toEqual({ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', name: 'Surf Excel Easy Wash 500 g' }] });
    expect(ownerVoiceRequest().context?.last_action).toEqual(useOwnerVoice.getState().lastAction);
  });

  it('sends when the catalogue last changed on this device (catalogue_changed_at), and nothing before a load', () => {
    useOwnerCatalogue.setState({ changedAt: null });
    expect(ownerVoiceRequest().context).not.toHaveProperty('catalogue_changed_at');
    useOwnerCatalogue.setState({ changedAt: 1234 });
    expect(ownerVoiceRequest().context?.catalogue_changed_at).toBe(1234);
  });

  it('speaks the server echo in reply_language (the UI language), not the detected one', async () => {
    invokeVoice.mockResolvedValue(reply([{ type: 'navigate', screen: 'stock' }], 'ஸ்டாக்', { language: 'hi-IN', reply_language: 'ta' }));
    await useOwnerVoice.getState().sendText('stock dikhao');
    expect(speak).toHaveBeenCalledWith('ஸ்டாக்', 'ta');
  });

  it('a photo rides along once, with the 18 s timeout and "Reading the pack…" while waiting', async () => {
    attachImageToNextVoiceRequest('/9j/AAAA');
    let busyReading = false;
    invokeVoice.mockImplementation(async () => {
      busyReading = useOwnerVoice.getState().readingImage;
      return reply([tiger]);
    });
    await useOwnerVoice.getState().sendText('idha add panniko');
    expect(invokeVoice.mock.calls[0]![0]).toMatchObject({ image_base64: '/9j/AAAA', image_mime: 'image/jpeg' });
    expect(invokeVoice.mock.calls[0]![1]).toBe(VOICE_IMAGE_TIMEOUT_MS);
    expect(busyReading).toBe(true);
    expect(useOwnerVoice.getState().readingImage).toBe(false);
    invokeVoice.mockResolvedValue(reply([]));
    await useOwnerVoice.getState().sendText('stock kaattu');
    expect(invokeVoice.mock.calls[1]![0].image_base64).toBeUndefined();
    expect(invokeVoice.mock.calls[1]![1]).toBe(10_000);
  });

  it('audio with a photo uses invokeVoiceAudio with the image and the long timeout', async () => {
    attachImageToNextVoiceRequest('/9j/BBBB');
    invokeVoiceAudio.mockResolvedValue(reply([]));
    await useOwnerVoice.getState().sendAudio(new Blob(['x']));
    expect(invokeVoiceAudio.mock.calls[0]![1]).toMatchObject({ image_base64: '/9j/BBBB' });
    expect(invokeVoiceAudio.mock.calls[0]![2]).toBe(VOICE_IMAGE_TIMEOUT_MS);
  });
});

describe('new item confirm card', () => {
  it('add_product opens the card; "onnu 50 rs" fills the rate; "seri" confirms by voice with no server call', async () => {
    invokeVoice.mockResolvedValueOnce(reply([tiger], 'New item: Tiger biscuit. Confirm?'));
    await useOwnerVoice.getState().sendText('pudhu item add pannu tiger biscuit');
    const p = useOwnerVoice.getState().proposal;
    expect(p?.draft).toMatchObject({ name: 'Tiger biscuit', pack: '100 g', rate: '5', qty: '20' });

    invokeVoice.mockResolvedValueOnce(reply([{ type: 'set_price', price_paise: 5000, applies_to: 'last_item' }], 'Rate ₹50'));
    await useOwnerVoice.getState().sendText('onnu 50 rs');
    expect(setPrice).not.toHaveBeenCalled();
    expect(useOwnerVoice.getState().proposal?.draft.rate).toBe('50');
    expect(useOwnerVoice.getState().proposal?.key).not.toBe(p?.key);

    createProduct.mockResolvedValue({ shop_product_id: 'new1', product_id: 'p9', name: 'Tiger biscuit 100 g', stock: 20, created: true });
    removeStock.mockResolvedValue({});
    await useOwnerVoice.getState().sendText('seri');
    expect(invokeVoice).toHaveBeenCalledTimes(2);
    expect(createProduct).toHaveBeenCalledWith(expect.objectContaining({ name: 'Tiger biscuit', price_paise: 5000, qty: 20, pack_size: 100, unit: 'g' }));
    const s = useOwnerVoice.getState();
    expect(s.proposal).toBeNull();
    expect(s.lastAction).toEqual({ type: 'add_product', items: [{ shop_product_id: 'new1', name: 'Tiger biscuit 100 g' }] });
    expect(s.feedback?.text).toBe('Added Tiger biscuit 100 g');
    expect(useOwnerUi.getState().catalogueTick).toBeGreaterThan(0);
    await s.runUndo();
    expect(removeStock).toHaveBeenCalledWith('new1', 20, expect.any(String));
  });

  it('a spoken "seri" (audio) is read from the transcript and confirms', async () => {
    useOwnerVoice.setState({ proposal: { draft: { name: 'Tiger', brand: '', pack: '100 g', is_loose: false, unit: 'g', rate: '5', mrp: '', qty: '1', expiry: '' }, alternatives: [], source: 'voice', key: 1 } });
    invokeVoiceAudio.mockResolvedValue({ ...reply([{ type: 'add_items', items: [] }]), transcript: 'சரி' });
    createProduct.mockResolvedValue({ shop_product_id: 'n', product_id: 'p', name: 'Tiger', stock: 1, created: true });
    await useOwnerVoice.getState().sendAudio(new Blob(['x']));
    expect(createProduct).toHaveBeenCalled();
  });

  it('"venda" / "nahi" cancels; an invalid draft is not written and the problem is spoken', async () => {
    const draft = { name: 'Tiger', brand: '', pack: '', is_loose: false, unit: 'pcs' as const, rate: '5', mrp: '', qty: '1', expiry: '' };
    useOwnerVoice.setState({ proposal: { draft, alternatives: [], source: 'voice', key: 1 } });
    await useOwnerVoice.getState().sendText('seri');
    expect(createProduct).not.toHaveBeenCalled();
    expect(useOwnerVoice.getState().feedback?.text).toBe('Enter the pack size');
    await useOwnerVoice.getState().sendText('nahi');
    expect(useOwnerVoice.getState().proposal).toBeNull();
    expect(invokeVoice).not.toHaveBeenCalled();
  });

  it('an alternative chip receives into that existing item, with Undo', async () => {
    useOwnerVoice.setState({ proposal: { draft: { name: 'Surf', brand: '', pack: '500 g', is_loose: false, unit: 'g', rate: '', mrp: '', qty: '10', expiry: '2027-01-31' }, alternatives: [{ id: 'surf-s', label: 'Surf 500 g' }], source: 'image', key: 1 } });
    receiveStock.mockResolvedValue({ shop_product_id: 'surf-s', name: surf.name, stock: 23, delta: 10, type: 'receipt', movement_id: 'm' });
    await useOwnerVoice.getState().pickAlternative('surf-s');
    expect(receiveStock).toHaveBeenCalledWith('surf-s', 10, expect.any(String), '2027-01-31');
    expect(useOwnerVoice.getState().undo?.label).toBe('Undo stock');
  });
});

describe('rate confirm and chips', () => {
  it('needs_confirm waits; "haan" applies it with Undo', async () => {
    invokeVoice.mockResolvedValueOnce(reply([{ type: 'set_price', shop_product_id: 'surf-s', price_paise: 6200, needs_confirm: true }]));
    await useOwnerVoice.getState().sendText('Surf rate 62');
    expect(useOwnerVoice.getState().priceConfirm).toMatchObject({ shop_product_id: 'surf-s', price_paise: 6200 });
    setPrice.mockResolvedValue({ shop_product_id: 'surf-s', name: surf.name, price_paise: 6200, old_price_paise: 6000, mrp_paise: 6000, above_mrp: true });
    await useOwnerVoice.getState().sendText('haan');
    expect(setPrice).toHaveBeenCalledWith({ p_shop_product_id: 'surf-s', p_price_paise: 6200 });
    expect(useOwnerVoice.getState().feedback?.text).toContain('above the MRP');
    expect(useOwnerVoice.getState().undo?.label).toBe('Undo rate');
  });

  it("a chip with then 'set_price' sets the rate (never a bill line); an unknown then re-asks", async () => {
    const ask = { type: 'ask_clarification', question: 'Which Surf?', options: [{ shop_product_id: 'surf-s', label: 'Surf 500 g' }], spoken_phrase: 'surf', then: 'set_price', price_paise: 5800 };
    useOwnerVoice.setState({ clarifications: [ask as never, { ...ask, then: 'brand_new' } as never] });
    setPrice.mockResolvedValue({ shop_product_id: 'surf-s', name: surf.name, price_paise: 5800, old_price_paise: 6000, mrp_paise: 6000 });
    await useOwnerVoice.getState().pickChip(1, 'surf-s');
    expect(useOwnerVoice.getState().clarifications).toHaveLength(2);
    expect(speak).toHaveBeenLastCalledWith('Which Surf?', 'en');
    await useOwnerVoice.getState().pickChip(0, 'surf-s');
    expect(setPrice).toHaveBeenCalledTimes(1);
    expect(useBillStore.getState().bills).toEqual({});
  });
});

describe('review r4 regressions', () => {
  const draft = { name: 'Tiger', brand: '', pack: '100 g', is_loose: false, unit: 'g' as const, rate: '5', mrp: '', qty: '20', expiry: '' };

  it('a double-tapped Confirm (or a tap racing "seri") calls create_product once', async () => {
    useOwnerVoice.setState({ proposal: { draft, alternatives: [], source: 'voice', key: 1 } });
    let resolve!: (v: unknown) => void;
    createProduct.mockImplementation(() => new Promise((r) => (resolve = r)));
    const a = useOwnerVoice.getState().confirmProduct();
    const b = useOwnerVoice.getState().confirmProduct();
    resolve({ shop_product_id: 'n', product_id: 'p', name: 'Tiger', stock: 20, created: true });
    await Promise.all([a, b]);
    expect(createProduct).toHaveBeenCalledTimes(1);
    expect(useOwnerVoice.getState().undo).not.toBeNull();
  });

  it('confirming from the card while a voice request is in flight leaves that request busy', async () => {
    useOwnerVoice.setState({ busy: true, proposal: { draft, alternatives: [], source: 'voice', key: 1 } });
    createProduct.mockResolvedValue({ shop_product_id: 'n', product_id: 'p', name: 'Tiger', stock: 20, created: true });
    await useOwnerVoice.getState().confirmProduct();
    expect(useOwnerVoice.getState().busy).toBe(true);
  });

  it('a bare "seri" / "ok" with nothing waiting changes nothing and shows no chips', async () => {
    invokeVoiceAudio.mockResolvedValue({
      ...reply([{ type: 'ask_clarification', question: 'Which one did you mean?', options: [{ shop_product_id: 'surf-s', label: 'Surf' }], spoken_phrase: 'seri', then: 'add_items' }], 'Which one did you mean?'),
      transcript: 'seri',
    });
    await useOwnerVoice.getState().sendAudio(new Blob(['x']));
    expect(useOwnerVoice.getState().clarifications).toEqual([]);
    expect(speak).not.toHaveBeenCalled();
  });

  it('after a "how many came?" receipt, "onnu 50 rs" refers to that item (last_action updated)', async () => {
    useOwnerVoice.setState({ lastAction: { type: 'add_items', items: [{ shop_product_id: 'other', name: 'Other' }] }, qtyPrompt: { shop_product_id: 'surf-s', label: 'Surf Excel Easy Wash 500 g' } });
    receiveStock.mockResolvedValue({ shop_product_id: 'surf-s', name: surf.name, stock: 23, delta: 10, type: 'receipt', movement_id: 'm' });
    await useOwnerVoice.getState().pickQty(10);
    expect(useOwnerVoice.getState().lastAction).toEqual({ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', name: 'Surf Excel Easy Wash 500 g' }] });
  });
});
