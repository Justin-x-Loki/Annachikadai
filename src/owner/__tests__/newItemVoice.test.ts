// Voice new item: the confirm card asks for its name, quantity and price, one at a time, and each
// spoken answer fills the open card (context.new_item.ask).
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage } from '@/lib/i18n.ts';
import { clearAttachedImage } from '@/voice/imageAttachment';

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

const { useOwnerVoice, ownerVoiceRequest } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');

const surf = {
  shop_product_id: 'surf-s', product_id: 'p1', name: 'Surf Excel Easy Wash 500 g', brand: 'Surf Excel', category: 'x',
  pack_size: 500, unit: 'pcs' as const, is_loose: false, price_paise: 6000, mrp_paise: 6000, stock: 13, reorder_level: 2,
};
const reply = (intents: unknown[], echo = 'echo', extra: Record<string, unknown> = {}): VoiceResponse =>
  ({ transcript: 'x', language: 'ta-IN', intents, echo_text: echo, model: null, fast_path: true, timings: {}, ...extra }) as unknown as VoiceResponse;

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


const ap = (x: Record<string, unknown>) => ({ type: 'add_product', name: '', is_loose: false, needs_confirm: true, source: 'voice', ...x });
const say = async (text: string, intents: unknown[], echo = 'echo') => {
  invokeVoice.mockResolvedValueOnce({ ...reply(intents, echo), transcript: text });
  await useOwnerVoice.getState().sendText(text);
  return invokeVoice.mock.calls.at(-1)![0];
};
const lastSpoken = () => speak.mock.calls.at(-1)?.[0];

describe('voice new item: asks for name, quantity and price', () => {
  it('"add new item" with nothing else: empty card, asks the name, then quantity, then price; "seri" saves it', async () => {
    const first = await say('add new item', [ap({})], 'New item: say or type its name.');
    expect(first.context.new_item).toEqual({ card: true });
    expect(useOwnerVoice.getState().proposal?.ask).toBe('name');
    expect(lastSpoken()).toBe('New item: what is its name?');

    const second = await say('Tiger biscuit', [ap({ name: 'Tiger biscuit' })], 'New item: Tiger biscuit. Please confirm');
    // Merged shape: the open card's values ride along (the empty card has the default pack only).
    expect(second.context.new_item).toEqual({ card: true, ask: 'name', values: { pack_size: 1, unit: 'pcs' } });
    expect(useOwnerVoice.getState().proposal?.draft).toMatchObject({ name: 'Tiger biscuit', pack: '1 pcs' });
    expect(lastSpoken()).toBe('Tiger biscuit: how many came in?');

    const third = await say('twenty', [ap({ qty: 20 })]);
    expect(third.context.new_item).toEqual({ card: true, ask: 'qty', values: { name: 'Tiger biscuit', pack_size: 1, unit: 'pcs' } });
    expect(useOwnerVoice.getState().proposal?.draft).toMatchObject({ name: 'Tiger biscuit', qty: '20' });
    expect(lastSpoken()).toBe('Tiger biscuit: what is the price of one?');

    await say('pathu rubai', [ap({ price_paise: 1000 })]);
    const p = useOwnerVoice.getState().proposal!;
    expect(p.draft).toMatchObject({ name: 'Tiger biscuit', qty: '20', rate: '10', pack: '1 pcs' });
    expect(p.ask).toBeUndefined();
    expect(lastSpoken()).toBe('Tiger biscuit: 20, ₹10 each. Say “seri” or tap Confirm.');
    expect(ownerVoiceRequest().context?.new_item).toEqual({ card: true, values: { name: 'Tiger biscuit', pack_size: 1, unit: 'pcs', price_paise: 1000, qty: 20 } });

    createProduct.mockResolvedValue({ shop_product_id: 'n1', product_id: 'p9', name: 'Tiger biscuit', stock: 20, created: true });
    await useOwnerVoice.getState().sendText('seri');
    expect(createProduct).toHaveBeenCalledWith(expect.objectContaining({ name: 'Tiger biscuit', qty: 20, price_paise: 1000, pack_size: 1, unit: 'pcs' }));
  });

  it('everything said at once: no questions, the server echo is spoken', async () => {
    await say('new item Tiger biscuit 20 packet 10 rupees', [ap({ name: 'Tiger biscuit', qty: 20, price_paise: 1000 })], 'New item: Tiger biscuit, ₹10, 20 packets. Please confirm');
    expect(useOwnerVoice.getState().proposal?.ask).toBeUndefined();
    expect(lastSpoken()).toBe('New item: Tiger biscuit, ₹10, 20 packets. Please confirm');
  });

  it('only the price missing: asks just the price', async () => {
    await say('new item Tiger biscuit 20 packet', [ap({ name: 'Tiger biscuit', qty: 20 })]);
    expect(useOwnerVoice.getState().proposal?.ask).toBe('price');
    expect(lastSpoken()).toBe('Tiger biscuit: what is the price of one?');
  });

  it('"seri" before the card is complete asks for what is missing, saves nothing', async () => {
    await say('new item Tiger biscuit', [ap({ name: 'Tiger biscuit' })]);
    await useOwnerVoice.getState().sendText('seri');
    expect(createProduct).not.toHaveBeenCalled();
    expect(lastSpoken()).toBe('Tiger biscuit: how many came in?');
  });

  it('"new item <name>" while a qty question is open starts a new card instead of merging', async () => {
    await say('new item Tiger biscuit', [ap({ name: 'Tiger biscuit', price_paise: 500 })]);
    await say('new item Good Day', [ap({ name: 'Good Day' })]);
    expect(useOwnerVoice.getState().proposal?.draft).toMatchObject({ name: 'Good Day', rate: '' });
  });

  it('typing a field on the card moves the question on', async () => {
    await say('new item Tiger biscuit', [ap({ name: 'Tiger biscuit' })]);
    const p = useOwnerVoice.getState().proposal!;
    useOwnerVoice.getState().editProposal({ ...p.draft, qty: '12' });
    expect(useOwnerVoice.getState().proposal?.ask).toBe('price');
  });

  it('ta: the questions are in the UI language', async () => {
    setUiLanguage('ta');
    await say('pudhu item', [ap({})]);
    expect(lastSpoken()).toBe('புது பொருள்: அதன் பெயர் என்ன?');
  });
});
