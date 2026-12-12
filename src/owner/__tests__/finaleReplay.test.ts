// Finale integration replay: every production transcript of the reliability hand-off (C1–C5, S1–S2,
// B1–B2, K1–K2, N1, the expiry / discount addendum) and the voice new item dialogue (ask name ->
// "Tiger biscuit" -> ask qty -> "irupathu packet" -> ask price -> "pathu rubai" -> "seri"), on the
// merged code: the app's store builds the request, the REAL server pipeline (fake Supabase, mocked
// STT / text model) answers it, the app applies the reply. Only the network is mocked.
import { VoiceRequestSchema } from '@shared/contracts/voice.ts';
import type { CatalogueItem } from '@shared/contracts/types.ts';
import { echoBrandItems, PROD_5050_GTIN, prodBritannia5050, reliabilityItems, scanAliases, scanCatalogue } from '@shared/lang/__fixtures__/scan-catalogue.ts';
import { clearCatalogueCache } from '@shared/voice/catalogue-cache.ts';
import { runPipeline } from '@shared/voice/pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from '@shared/voice/__tests__/fake-backend.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage } from '@/lib/i18n.ts';

import { useBillStore } from '../billStore.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const invokeVoiceAudio = vi.hoisted(() => vi.fn());
const createProduct = vi.hoisted(() => vi.fn());
const receiveStock = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue, createProduct, setPrice: vi.fn(), getExpiring: vi.fn(async () => []), setExpiry: vi.fn(), setProductGtin: vi.fn() }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio, ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: '11111111-1111-4111-8111-111111111111', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel: vi.fn() }) }));
vi.mock('../stock.ts', async (orig) => ({ ...(await orig<typeof import('../stock.ts')>()), receiveStock, removeStock: vi.fn() }));

const { useOwnerVoice, setOwnerBarcodeSource } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');
const { useOwnerUi } = await import('../ownerUi.ts');

const P5050 = 'sp-prod5050';
const U = '8901234567890'; // a barcode no item of the shop has
const maggi: CatalogueItem = { ...prodBritannia5050(), shop_product_id: 'sp-maggi', product_id: 'p-maggi', name: 'Maggi Noodles 70 g', brand: 'Maggi', pack_size: 70, unit: 'g', price_paise: 1400, gtin: '8901058000016' };
const CATALOGUE: CatalogueItem[] = [...scanCatalogue(), ...echoBrandItems(), ...reliabilityItems(), prodBritannia5050(), maggi];
const fails = () => new Response(JSON.stringify({ error: { message: 'down' } }), { status: 502 });
/** The text model: answers with no tool call (as in reliability.test.ts); `fails` = the model is down. */
let llm: () => Response | [] = () => [];

/** The bridge: the app's request goes through the contract and the real pipeline. */
async function serve(body: unknown) {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: CATALOGUE, aliases: scanAliases() });
  const fm = fetchMock({ llm });
  const request = VoiceRequestSchema.parse(body);
  const r = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
  return r.response;
}

beforeEach(() => {
  llm = () => [];
  for (const m of [invokeVoice, invokeVoiceAudio, createProduct, receiveStock, speak, getCatalogue]) m.mockReset();
  invokeVoice.mockImplementation((body: unknown) => serve(body));
  // Audio: the "speech" is the text the test puts on the request (STT is mocked away).
  invokeVoiceAudio.mockImplementation((wav: Blob & { said?: string }, rest: object) => serve({ ...rest, text: wav.said }));
  getCatalogue.mockResolvedValue(CATALOGUE);
  const index = new Map(CATALOGUE.map((c) => [c.shop_product_id, c]));
  useOwnerCatalogue.setState({ shopId: SHOP_ID, items: CATALOGUE, index, ready: Promise.resolve(index) } as never);
  useBillStore.setState({ bills: { 1: { bill_no: 1, lines: [] }, 2: { bill_no: 2, lines: [] } }, active: 1, history: [] } as never);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false });
  useOwnerUi.setState({ scanOpen: false, scanTarget: 'stock' } as never);
  setOwnerBarcodeSource(null);
  setUiLanguage('en');
});

const say = (text: string) => useOwnerVoice.getState().sendText(text);
const speakAudio = (said: string) => useOwnerVoice.getState().sendAudio(Object.assign(new Blob(['x']), { said }));
const lines = (n: 1 | 2) => (useBillStore.getState().bills[n]?.lines ?? []).map((l) => [l.shop_product_id, l.qty]);
const lastReply = () => invokeVoice.mock.results.at(-1)!.value as ReturnType<typeof serve>;
const lastSpoken = () => speak.mock.calls.at(-1)?.[0];
const scanSheet = (target: 'bill' | 'stock', barcode: string | null) => {
  useOwnerUi.setState({ scanOpen: true, scanTarget: target } as never);
  setOwnerBarcodeSource(() => barcode);
};

describe('counter transcripts', () => {
  it('C1 "Bill two Britannia fifty fifty rendu." -> Bill 2 gets 50-50 x2', async () => {
    await say('Bill two Britannia fifty fifty rendu.');
    expect(lines(2)).toEqual([[P5050, 2]]);
    expect((await lastReply()).fast_path).toBe(true);
  });
  it('C2 "Bill two-la vandhu adhe maadhiri Britannia fifty fifty one add pannikkonga." -> Bill 2 gets 50-50 x1, no model', async () => {
    await say('Bill two-la vandhu adhe maadhiri Britannia fifty fifty one add pannikkonga.');
    expect(lines(2)).toEqual([[P5050, 1]]);
  });
  it('C3 "Bill two-la Britannia fifty fifty one ad." -> Bill 2 gets 50-50 x1', async () => {
    await say('Bill two-la Britannia fifty fifty one ad.');
    expect(lines(2)).toEqual([[P5050, 1]]);
  });
  it('C4 "Bill one-ukku Britain-e fifty fifty one add pannu." -> Bill 1 gets 50-50 x1', async () => {
    await say('Bill one-ukku Britain-e fifty fifty one add pannu.');
    expect(lines(1)).toEqual([[P5050, 1]]);
  });
  it('C5 "Thambi, oru packet, oru packet." -> nothing added, asked', async () => {
    await say('Thambi, oru packet, oru packet.');
    expect(lines(1)).toEqual([]);
    expect(lines(2)).toEqual([]);
    expect(useOwnerVoice.getState().clarifications.length).toBeGreaterThan(0);
  });
  it('S1 "Amul butter two hundred gram new stock tin." -> "How many came in?" for Amul Butter 200 g, nothing written', async () => {
    await say('Amul butter two hundred gram new stock tin.');
    expect(receiveStock).not.toHaveBeenCalled();
    const c = useOwnerVoice.getState().clarifications;
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ question: 'How many came in?', options: [{ shop_product_id: 'sp-butter200' }] });
  });
  it('S2 "Amul Fresh Paneer two hundred gram pathu quantity vandhirukku, update pannikko." -> receive x10 only', async () => {
    receiveStock.mockResolvedValue({ stock: 20 });
    await say('Amul Fresh Paneer two hundred gram pathu quantity vandhirukku, update pannikko.');
    expect((await lastReply()).intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-paneer200', qty: 10 }] }]);
    expect(receiveStock).toHaveBeenCalledTimes(1);
    expect(receiveStock.mock.calls[0]![0]).toBe('sp-paneer200');
  });
});

describe('scan sheet transcripts (fix 6: the bill page opens the bill sheet)', () => {
  it('B1 "Indha item pathu add pannikko bill two-kku." (bill sheet, 50-50 barcode) -> Bill 2 gets 50-50 x10', async () => {
    scanSheet('bill', PROD_5050_GTIN);
    await say('Indha item pathu add pannikko bill two-kku.');
    expect(lines(2)).toEqual([[P5050, 10]]);
  });
  it('B2 "Idha paatha add pannikko." (bill sheet) -> "How many?" for 50-50, nothing added', async () => {
    scanSheet('bill', PROD_5050_GTIN);
    await say('Idha paatha add pannikko.');
    expect(lines(1)).toEqual([]);
    expect(useOwnerVoice.getState().qtyPrompt).toMatchObject({ shop_product_id: P5050, bill: {} });
  });
  it('K1 in the stock sheet: one line, nothing written; in the bill sheet: bill 1, "How many?"', async () => {
    scanSheet('stock', PROD_5050_GTIN);
    await say('Indha barcode-la irukkiradha bill onnukku add pannippom.');
    expect(receiveStock).not.toHaveBeenCalled();
    expect(useOwnerVoice.getState().feedback?.text).toContain('This camera is for receiving stock.');
    useOwnerVoice.getState().clear();
    scanSheet('bill', PROD_5050_GTIN);
    await say('Indha barcode-la irukkiradha bill onnukku add pannippom.');
    expect(useOwnerVoice.getState().qtyPrompt).toMatchObject({ shop_product_id: P5050, bill: { bill_no: 1 } });
  });
  it('K2 "Britannia fifty fifty, link this barcode to Britannia fifty fifty." (stock sheet, already linked): says so, asks how many', async () => {
    scanSheet('stock', PROD_5050_GTIN);
    await say('Britannia fifty fifty, link this barcode to Britannia fifty fifty.');
    expect(receiveStock).not.toHaveBeenCalled();
    expect(useOwnerVoice.getState().feedback?.text).toBe('This barcode is already saved for this item. How many came in?');
    expect(useOwnerVoice.getState().qtyPrompt).toMatchObject({ shop_product_id: P5050 });
  });
});

describe('N1: the open card filled by one sentence', () => {
  it('model down: scan sheet, unknown barcode: "New item Britannia fifty fifty …" then N1 -> the same card: pack 100 g, rate ₹10, qty 10, same barcode; "seri" saves it once', async () => {
    llm = fails;
    scanSheet('stock', U);
    await say('New item Britannia fifty fifty add this to the same barcode as in screen.');
    const first = useOwnerVoice.getState().proposal!;
    expect(first).toMatchObject({ gtin: U, draft: { name: 'Britannia 50-50' } });
    setOwnerBarcodeSource(() => null); // the code went out of view
    await say('Hundred grams pack each cost rupees ten rupees, totally ten quantity.');
    const p = useOwnerVoice.getState().proposal!;
    expect(p.draft).toMatchObject({ name: 'Britannia 50-50', pack: '100 g', rate: '10', qty: '10' });
    expect(p.gtin).toBe(U);
    expect(lastSpoken()).toBe('Updated: pack 100 g. Britannia 50-50: 10, ₹10 each. Say “seri” or tap Confirm.');
    createProduct.mockResolvedValue({ shop_product_id: 'n1', name: 'Britannia 50-50', stock: 10, unit: 'g', is_loose: false, created: true, gtin: U, gtin_saved: true });
    await speakAudio('seri');
    expect(createProduct).toHaveBeenCalledTimes(1);
    expect(createProduct.mock.calls[0]![0]).toMatchObject({ name: 'Britannia 50-50', pack_size: 100, unit: 'g', price_paise: 1000, qty: 10, gtin: U });
  });
});

describe('his new-item dialogue, on the merged shape', () => {
  it('ask name -> "Tiger biscuit" -> ask qty -> "irupathu packet" -> ask price -> "pathu rubai" -> "seri"', async () => {
    await say('add new item');
    expect(useOwnerVoice.getState().proposal?.ask).toBe('name');
    expect(lastSpoken()).toBe('New item: what is its name?');
    await say('Tiger biscuit');
    expect(invokeVoice.mock.calls.at(-1)![0].context.new_item).toMatchObject({ card: true, ask: 'name' });
    expect(lastSpoken()).toBe('Tiger biscuit: how many came in?');
    await say('irupathu packet');
    expect(invokeVoice.mock.calls.at(-1)![0].context.new_item).toMatchObject({ card: true, ask: 'qty', values: { name: 'Tiger biscuit' } });
    expect(lastSpoken()).toBe('Tiger biscuit: what is the price of one?');
    await say('pathu rubai');
    expect(useOwnerVoice.getState().proposal?.draft).toMatchObject({ name: 'Tiger biscuit', qty: '20', rate: '10', pack: '1 pcs' });
    expect(lastSpoken()).toBe('Tiger biscuit: 20, ₹10 each. Say “seri” or tap Confirm.');
    createProduct.mockResolvedValue({ shop_product_id: 'n2', name: 'Tiger biscuit', stock: 20, unit: 'pcs', is_loose: false, created: true });
    await speakAudio('seri');
    expect(createProduct).toHaveBeenCalledTimes(1);
    expect(createProduct.mock.calls[0]![0]).toMatchObject({ name: 'Tiger biscuit', qty: 20, price_paise: 1000, pack_size: 1, unit: 'pcs' });
    expect(lines(1)).toEqual([]);
  });

  it('"seri" with a field missing asks for it; "Bill 1 close" said while the card is open closes the bill, the card stays', async () => {
    await say('new item Tiger biscuit');
    await speakAudio('seri');
    expect(createProduct).not.toHaveBeenCalled();
    expect(lastSpoken()).toBe('Tiger biscuit: how many came in?');
    useBillStore.setState({ bills: { 1: { bill_no: 1, lines: [{ shop_product_id: P5050, name: 'Britannia 50-50', qty: 1, unit: 'pcs', price_paise: 2500 }] } }, active: 1, history: [] } as never);
    await say('Bill 1 close');
    expect((await lastReply()).intents.map((i) => i.type)).toEqual(['close_bill']);
    expect(useOwnerVoice.getState().proposal?.draft.name).toBe('Tiger biscuit');
  });
});

describe('expiry / discount addendum', () => {
  it('"Maggi expire aagiduchu" and "naalu Maggi damage" add nothing; "enna expire aagudhu" lists expiring items', async () => {
    await say('Maggi expire aagiduchu');
    expect(lines(1)).toEqual([]);
    expect(useOwnerVoice.getState().clarifications[0]?.question ?? useOwnerVoice.getState().feedback?.text).toContain('To set an expiry date');
    await say('naalu Maggi damage');
    expect(lines(1)).toEqual([]);
    await say('enna expire aagudhu');
    expect((await lastReply()).intents).toEqual([{ type: 'query_expiring' }]);
  });
  it('"Bill 1, oru Parle-G" with a card open: the line is added, the card stays', async () => {
    await say('new item Tiger biscuit');
    await say('Bill 1, oru Parle-G');
    expect(lines(1)).toEqual([['sp-parle130', 1]]);
    expect(useOwnerVoice.getState().proposal?.draft.name).toBe('Tiger biscuit');
  });
});
