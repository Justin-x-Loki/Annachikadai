// The open new-item card as a voice form (reliability fix 5, merged into the voice new item flow).
// Every request carries the card's current values (typed edits included) as context.new_item.values,
// at the counter and in the scan sheet; an answer for the open card is merged into it (his
// mergeProposal: said values overwrite, the rest stays, the barcode stays); a sentence that said
// more than the asked field is read back ("Updated: pack 100 g."); "save" / "add pannu" confirm,
// "rehne do" / "close" dismiss; a pack typed without a unit is never saved as pcs; a bill command said
// while the card is open is done as usual and the card stays. Server, STT and Supabase are mocked.
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { VoiceRequestSchema } from '@shared/contracts/voice.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DICTIONARIES, setUiLanguage, UI_LANGUAGES } from '@/lib/i18n.ts';

import { useBillStore } from '../billStore.ts';
import { draftToInput, EMPTY_DRAFT } from '../productDraft.ts';
import { yesNo } from '../voiceActions.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const invokeVoiceAudio = vi.hoisted(() => vi.fn());
const createProduct = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue, createProduct, setPrice: vi.fn(), getExpiring: vi.fn(), setExpiry: vi.fn(), setProductGtin: vi.fn() }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio, ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: '11111111-1111-4111-8111-111111111111', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel: vi.fn() }) }));
vi.mock('../stock.ts', async (orig) => ({ ...(await orig<typeof import('../stock.ts')>()), receiveStock: vi.fn(), removeStock: vi.fn() }));

const { useOwnerVoice, ownerVoiceRequest, cardValues } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');
const { useOwnerUi } = await import('../ownerUi.ts');

const GTIN = '8901234567890';
const parle = { shop_product_id: 'sp-parle', product_id: 'p1', name: 'Parle-G 130 g', brand: 'Parle', category: 'x', pack_size: 130, unit: 'pcs' as const, is_loose: false, price_paise: 1000, mrp_paise: 1000, stock: 40, reorder_level: 2 };
const reply = (intents: unknown[], echo = 'echo', transcript = 'x'): VoiceResponse =>
  ({ transcript, language: 'en-IN', intents, echo_text: echo, model: null, fast_path: false, timings: {} }) as unknown as VoiceResponse;
const card5050 = { type: 'add_product', name: 'Britannia 50-50', brand: 'Britannia', is_loose: false, price_paise: null, mrp_paise: null, expiry: null, needs_confirm: true, source: 'voice', gtin: GTIN };
const filled = { ...card5050, pack_size: 100, unit: 'g', price_paise: 1000, qty: 10 };
const lastSpoken = () => speak.mock.calls.at(-1)?.[0];

beforeEach(() => {
  for (const m of [invokeVoice, invokeVoiceAudio, createProduct, getCatalogue, speak]) m.mockReset();
  getCatalogue.mockResolvedValue([parle]);
  const index = new Map([[parle.shop_product_id, parle]]);
  useOwnerCatalogue.setState({ shopId: 'shop', items: [parle], index, ready: Promise.resolve(index) } as never);
  useBillStore.setState({ bills: { 1: { bill_no: 1, lines: [] } }, active: 1, history: [] } as never);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false });
  useOwnerUi.setState({ scanOpen: false });
  setUiLanguage('en');
});

async function openCard() {
  invokeVoice.mockResolvedValueOnce(reply([card5050], 'New item: Britannia 50-50. Please confirm', 'New item Britannia fifty fifty'));
  await useOwnerVoice.getState().sendText('New item Britannia fifty fifty');
  const p = useOwnerVoice.getState().proposal;
  expect(p?.draft.name).toBe('Britannia 50-50');
  return p!;
}

describe('the request carries the open card (context.new_item.values)', () => {
  it('nothing open: only { card: true }', () => {
    expect(ownerVoiceRequest().context?.new_item).toEqual({ card: true });
  });

  it('at the counter: the card values, typed edits included, valid for the server', async () => {
    const p = await openCard();
    useOwnerVoice.getState().editProposal({ ...p.draft, rate: '25', pack: '100 g', qty: '' });
    const req = ownerVoiceRequest();
    expect(req.context?.mode).toBeUndefined();
    expect(req.context?.new_item).toEqual({ card: true, ask: 'qty', values: { name: 'Britannia 50-50', brand: 'Britannia', pack_size: 100, unit: 'g', price_paise: 2500, gtin: GTIN } });
    const parsed = VoiceRequestSchema.parse({ ...req, text: 'pathu packet' });
    expect(parsed.context.new_item?.values).toMatchObject({ name: 'Britannia 50-50', pack_size: 100, unit: 'g', price_paise: 2500 });
  });

  it('in the scan sheet: with scan mode', async () => {
    await openCard();
    useOwnerUi.setState({ scanOpen: true, scanTarget: 'stock' } as never);
    expect(ownerVoiceRequest().context).toMatchObject({ mode: 'scan', new_item: { card: true, values: { name: 'Britannia 50-50', gtin: GTIN } } });
  });

  it('a bare typed pack ("100") is not sent as pcs', async () => {
    const p = await openCard();
    useOwnerVoice.getState().editProposal({ ...p.draft, pack: '100' });
    expect(cardValues()).not.toHaveProperty('pack_size');
  });

  it('a tapped unknown-barcode chip card asks for its name and sends its barcode', () => {
    useOwnerVoice.getState().proposeBarcodeItem(GTIN);
    expect(ownerVoiceRequest().context?.new_item).toEqual({ card: true, ask: 'name', values: { gtin: GTIN } });
  });
});

describe('the reply fills the open card', () => {
  it('N1: one sentence fills pack, rate and quantity of the SAME card (one card, barcode kept); the extra field is read back', async () => {
    await openCard();
    invokeVoice.mockResolvedValueOnce(reply([filled], 'New item: Britannia 50-50 …', 'Hundred grams pack …'));
    await useOwnerVoice.getState().sendText('Hundred grams pack each cost rupees ten rupees, totally ten quantity.');
    expect(invokeVoice.mock.calls.at(-1)![0].context.new_item).toMatchObject({ card: true, ask: 'qty', values: { name: 'Britannia 50-50', gtin: GTIN } });
    const q = useOwnerVoice.getState().proposal!;
    expect(q.draft).toMatchObject({ name: 'Britannia 50-50', pack: '100 g', unit: 'g', rate: '10', qty: '10' });
    expect(q.gtin).toBe(GTIN);
    expect(q.ask).toBeUndefined();
    expect(lastSpoken()).toBe('Updated: pack 100 g. Britannia 50-50: 10, ₹10 each. Say “seri” or tap Confirm.');
  });

  it('a value the reply left empty keeps what was typed', async () => {
    const p = await openCard();
    useOwnerVoice.getState().editProposal({ ...p.draft, rate: '25', pack: '100' });
    invokeVoice.mockResolvedValueOnce(reply([{ ...card5050, name: '', qty: 10 }], 'x'));
    await useOwnerVoice.getState().sendText('pathu packet');
    expect(useOwnerVoice.getState().proposal!.draft).toMatchObject({ rate: '25', pack: '100', qty: '10' });
  });

  it('a chip-tapped card: the name answer fills it and keeps the barcode', async () => {
    useOwnerUi.setState({ scanOpen: true, scanTarget: 'stock' } as never);
    useOwnerVoice.getState().proposeBarcodeItem(GTIN);
    invokeVoice.mockResolvedValueOnce(reply([{ ...card5050, gtin: undefined, name: 'Tiger biscuit', brand: null }], 'x'));
    await useOwnerVoice.getState().sendText('Tiger biscuit');
    const p = useOwnerVoice.getState().proposal!;
    expect(p.draft.name).toBe('Tiger biscuit');
    expect(p.gtin).toBe(GTIN);
    expect(lastSpoken()).toBe('Tiger biscuit: how many came in?');
  });

  it('ta / hi: the read-back of an extra field', async () => {
    for (const [lang, want] of [['ta', 'மாற்றினேன்: பேக் 100 g.'], ['hi', 'बदल दिया: पैक 100 g।']] as const) {
      useOwnerVoice.getState().clear();
      setUiLanguage(lang);
      await openCard();
      invokeVoice.mockResolvedValueOnce(reply([{ ...card5050, pack_size: 100, unit: 'g', qty: 10 }], 'x'));
      await useOwnerVoice.getState().sendText('hundred gram, pathu packet');
      expect(lastSpoken()).toMatch(new RegExp(`^${want.replace(/[.]/g, '\\.')} `));
    }
  });
});

describe('a bill command while the card is open', () => {
  it('"Bill 1, oru Parle-G": the line is added and the card stays open', async () => {
    await openCard();
    invokeVoice.mockResolvedValueOnce(reply([{ type: 'switch_bill', bill_no: 1 }, { type: 'add_items', items: [{ shop_product_id: 'sp-parle', qty: 1, unit: 'pcs', spoken: 'parle g', confidence: 0.95 }] }], 'Bill 1, 1 item, ₹10'));
    await useOwnerVoice.getState().sendText('Bill 1, oru Parle-G');
    expect(useBillStore.getState().bills[1]?.lines.map((l) => l.shop_product_id)).toEqual(['sp-parle']);
    expect(useOwnerVoice.getState().proposal?.draft.name).toBe('Britannia 50-50');
  });
});

describe('confirm and dismiss by voice', () => {
  for (const said of ['seri', 'ok', 'confirm pannu', 'save', 'add pannu', 'haan', 'theek hai', 'yes']) {
    it(`"${said}" confirms the card (no server round trip when typed)`, () => expect(yesNo(said)).toBe('yes'));
  }
  for (const said of ['cancel', 'vendaam', 'venda', 'nahi', 'rehne do', 'close']) {
    it(`"${said}" dismisses the card`, () => expect(yesNo(said)).toBe('no'));
  }
  it('"Bill close" is not a card answer', () => expect(yesNo('Bill close')).toBeNull());

  it('typed "save" with everything present creates the item once; "close" closes it', async () => {
    const p = await openCard();
    useOwnerVoice.getState().editProposal({ ...p.draft, pack: '100 g', rate: '10', qty: '10' });
    createProduct.mockResolvedValueOnce({ shop_product_id: 'new', name: 'Britannia 50-50', stock: 10, unit: 'g', is_loose: false, created: true, gtin: GTIN, gtin_saved: true });
    await useOwnerVoice.getState().sendText('save');
    expect(invokeVoice).toHaveBeenCalledTimes(1); // only the card-opening request
    expect(createProduct).toHaveBeenCalledTimes(1);
    expect(createProduct.mock.calls[0]![0]).toMatchObject({ name: 'Britannia 50-50', pack_size: 100, unit: 'g', price_paise: 1000, qty: 10, gtin: GTIN });
    await openCard();
    await useOwnerVoice.getState().sendText('close');
    expect(useOwnerVoice.getState().proposal).toBeNull();
  });

  it('"seri" with a field missing asks for it (his flow), nothing is created', async () => {
    const p = await openCard();
    useOwnerVoice.getState().editProposal({ ...p.draft, pack: '100 g', qty: '10' });
    await useOwnerVoice.getState().sendText('seri');
    expect(createProduct).not.toHaveBeenCalled();
    expect(lastSpoken()).toBe('Britannia 50-50: what is the price of one?');
  });

  it('spoken (audio) "seri": the transcript confirms the card', async () => {
    const p = await openCard();
    useOwnerVoice.getState().editProposal({ ...p.draft, pack: '100 g', rate: '10', qty: '10' });
    invokeVoiceAudio.mockResolvedValueOnce(reply([], '', 'seri'));
    createProduct.mockResolvedValueOnce({ shop_product_id: 'new', name: 'Britannia 50-50', stock: 10, unit: 'g', is_loose: false, created: true, gtin: GTIN, gtin_saved: true });
    await useOwnerVoice.getState().sendAudio(new Blob(['x']));
    expect(createProduct).toHaveBeenCalledTimes(1);
  });
});

describe('a pack typed or said with grams is never pcs', () => {
  it('draftToInput: "100 grams" is 100 g; a bare "100" asks for the unit; the card default "1 pcs" saves', () => {
    const base = { ...EMPTY_DRAFT, name: 'Britannia 50-50', rate: '25', qty: '10' };
    expect(draftToInput({ ...base, pack: '100 grams' })).toMatchObject({ ok: true, input: { pack_size: 100, unit: 'g' } });
    expect(draftToInput({ ...base, pack: '100' })).toMatchObject({ ok: false, error: 'add.needPackUnit', field: 'pack' });
    expect(draftToInput({ ...base, pack: '6 pcs' })).toMatchObject({ ok: true, input: { pack_size: 6, unit: 'pcs' } });
    expect(draftToInput({ ...base, pack: '1 pcs' })).toMatchObject({ ok: true, input: { pack_size: 1, unit: 'pcs' } });
  });

  it('the new strings exist in en / ta / hi', () => {
    for (const lang of UI_LANGUAGES) {
      for (const k of ['add.needPackUnit', 'voice.newItemUpdated', 'voice.cardPack', 'voice.cardRate', 'voice.cardQty', 'voice.cardName', 'voice.cardMrp', 'voice.cardExpiry'] as const) expect(DICTIONARIES[lang][k], `${lang} ${k}`).toBeTruthy();
    }
    expect(DICTIONARIES.en['add.needPackUnit']).toBe('Add the unit to the pack size: 100 g, 1 L or 6 pcs');
  });
});
