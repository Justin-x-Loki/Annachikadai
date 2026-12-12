// Reliability fixes for the finale, built from today's production log (speech-to-text verbatim).
// Production shop facts: the global alias "britannia" names Britannia Good Day Cashew 75 g, and the
// owner-created "Britannia 50-50" (pack 100, unit pcs, ₹25, barcode 6291007901085) exists too.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import type { CatalogueItem } from '../../contracts/types.ts';
import { VoiceRequestSchema, VoiceResponseSchema } from '../../contracts/voice.ts';
import { parseChunk } from '../../lang/normalise.ts';
import { normaliseBillRefs, prenormalise } from '../../lang/prenormalise.ts';
import { segmentUtterance } from '../../lang/segment.ts';
import { echoBrandItems, ownBritannia5050, PROD_5050_GTIN, prodBritannia5050, reliabilityItems, scanAliases, scanCatalogue } from '../../lang/__fixtures__/scan-catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { findNumberNamed, hasDoubledNumber } from '../number-names.ts';
import { runPipeline } from '../pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID, type FetchMock, type ToolCall } from './fake-backend.ts';

const TODAY = '2026-12-12';
const GTIN = PROD_5050_GTIN;

type Llm = (body: FetchMock['llmBodies'][number]) => ToolCall[] | Response;
interface RunOpts {
  ctx?: Record<string, unknown>;
  barcode?: string;
  llm?: Llm;
  /** Use the round-3 fixture spelling ("britannia 50 50", 100 g, no brand) instead of production's. */
  own?: boolean;
  extra?: CatalogueItem[];
  /** Replaces the whole catalogue. */
  catalogue?: CatalogueItem[];
  language?: 'en' | 'ta' | 'hi';
}

export function shop(own = false): CatalogueItem[] {
  return [...scanCatalogue(), ...echoBrandItems(), ...reliabilityItems(), own ? { ...ownBritannia5050(), gtin: GTIN } : prodBritannia5050()];
}

export async function run(text: string, o: RunOpts = {}) {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: o.catalogue ?? [...shop(o.own), ...(o.extra ?? [])], aliases: scanAliases() });
  const fm = fetchMock({ llm: o.llm ?? (() => []) });
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: TODAY, language_hint: 'en', ui_language: o.language ?? 'en',
    ...(o.barcode ? { barcode: o.barcode } : {}),
    context: { open_bills: [1, 2], active_bill: 1, ...(o.ctx ?? {}) },
  });
  const r = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
  expect(VoiceResponseSchema.safeParse(r.response).success).toBe(true);
  return { res: r.response, fm, debug: r.debug };
}

export const types = (intents: readonly Intent[]) => intents.map((i) => i.type);
export const asks = (intents: readonly Intent[]) => intents.filter((i): i is Extract<Intent, { type: 'ask_clarification' }> => i.type === 'ask_clarification');
const adds = (intents: readonly Intent[]) => intents.flatMap((i) => (i.type === 'add_items' ? i.items : []));
const P5050 = 'sp-prod5050';
const O5050 = 'sp-own5050';

beforeEach(() => clearCatalogueCache());

describe('fix 2: bill references with Tamil / Hindi case endings', () => {
  const cases: [string, string][] = [
    ['Bill two-la vandhu', 'Bill 2 vandhu'],
    ['bill two la Maggi', 'bill 2 Maggi'],
    ['bill twola', 'bill 2'],
    ['Bill one-ukku Britain-e', 'Bill 1 Britain-e'],
    ['bill onnukku add', 'bill 1 add'],
    ['add pannikko bill two-kku.', 'add pannikko bill 2.'],
    ['bill rendukku', 'bill 2'],
    ['bill 2 ku', 'bill 2'],
    ['bill do mein', 'bill 2'],
    ['bill do me', 'bill 2'],
    ['bill do ko', 'bill 2'],
    ['bill do pe', 'bill 2'],
    ['bill ek mein', 'bill 1'],
    ['bill number two', 'bill two'],
    ['rendavadhu bill', 'bill 2'],
    ['doosra bill mein', 'bill 2'],
    ['pil two-la', 'bill 2'],
  ];
  for (const [said, want] of cases) it(`"${said}" -> "${want}"`, () => expect(prenormalise(said).text).toBe(want));

  it('only right after "bill": "two-la" elsewhere, "bill two kela", "bill 2 kilo sugar" stay', () => {
    expect(normaliseBillRefs('two-la Britannia')).toBe('two-la Britannia');
    expect(normaliseBillRefs('bill two kela')).toBe('bill two kela');
    expect(normaliseBillRefs('bill 2 kilo sugar')).toBe('bill 2 kilo sugar');
  });

  it('segmented as switch_bill, never a quantity or part of a name', () => {
    for (const t of ['Bill two-la Britannia fifty fifty one ad.', 'bill rendukku Maggi', 'bill do mein Maggi', 'doosra bill Maggi']) {
      const segs = segmentUtterance(prenormalise(t).text, { today: TODAY });
      expect(segs[0], t).toMatchObject({ type: 'command', command: { kind: 'switch_bill', bill_no: 2 } });
      expect(segs.slice(1).every((s) => s.type === 'item' && !/two|rendu|do\b|doosra/i.test(s.chunk.product_phrase)), t).toBe(true);
    }
  });
});

describe('fix 1: number-named items ("Britannia 50-50") at the counter', () => {
  for (const own of [false, true]) {
    const id = own ? O5050 : P5050;
    const label = own ? 'fixture "britannia 50 50"' : 'production "Britannia 50-50"';
    it(`C1 "Bill two Britannia fifty fifty rendu." -> bill 2, 50-50 x2 (${label})`, async () => {
      const { res } = await run('Bill two Britannia fifty fifty rendu.', { own });
      expect(res.intents).toEqual([{ type: 'switch_bill', bill_no: 2 }, { type: 'add_items', items: [expect.objectContaining({ shop_product_id: id, qty: 2 })] }]);
    });
    it(`C2 "Bill two-la vandhu adhe maadhiri Britannia fifty fifty one add pannikkonga." -> bill 2, x1 (${label})`, async () => {
      const { res } = await run('Bill two-la vandhu adhe maadhiri Britannia fifty fifty one add pannikkonga.', { own });
      expect(res.intents).toEqual([{ type: 'switch_bill', bill_no: 2 }, { type: 'add_items', items: [expect.objectContaining({ shop_product_id: id, qty: 1 })] }]);
    });
    it(`C3 "Bill two-la Britannia fifty fifty one ad." -> bill 2, x1 (${label})`, async () => {
      const { res } = await run('Bill two-la Britannia fifty fifty one ad.', { own });
      expect(res.intents).toEqual([{ type: 'switch_bill', bill_no: 2 }, { type: 'add_items', items: [expect.objectContaining({ shop_product_id: id, qty: 1 })] }]);
    });
    it(`C4 "Bill one-ukku Britain-e fifty fifty one add pannu." -> bill 1, x1 (kept correct) (${label})`, async () => {
      const { res } = await run('Bill one-ukku Britain-e fifty fifty one add pannu.', { own });
      expect(res.intents).toEqual([{ type: 'switch_bill', bill_no: 1 }, { type: 'add_items', items: [expect.objectContaining({ shop_product_id: id, qty: 1 })] }]);
    });
  }

  it('no separate number: one 50-50 at the counter (the counter default), never 50 Good Day', async () => {
    const { res } = await run('Britannia fifty fifty');
    expect(adds(res.intents)).toEqual([expect.objectContaining({ shop_product_id: P5050, qty: 1 })]);
  });

  it('a doubled number no item name holds is never a quantity: asked, nothing added', async () => {
    const { res } = await run('Parle-G fifty fifty', { llm: () => [{ name: 'add_items', args: { items: [{ shop_product_id: 'sp-parle130', qty: 50, unit: 'pcs', spoken: 'Parle-G', confidence: 0.9 }] } }] });
    expect(adds(res.intents)).toEqual([]);
    expect(asks(res.intents)).toHaveLength(1);
    expect(asks(res.intents)[0]!.qty).toBeUndefined();
  });

  it('without the 50-50 item: "Britannia fifty fifty" asks (was 50 x Good Day)', async () => {
    const { res } = await run('Britannia fifty fifty', { catalogue: [...scanCatalogue(), ...echoBrandItems()] });
    expect(adds(res.intents)).toEqual([]);
    expect(asks(res.intents)[0]!.question).toBe('Which one did you mean?');
  });

  it('other words said with the name ("maska chaska"): the 50-50 is offered first, never locked', async () => {
    const { res } = await run('Britannia fifty fifty maska chaska rendu');
    expect(adds(res.intents).filter((a) => a.confidence >= 0.9)).toEqual([]);
  });

  it('the model\'s quantity equal to the bill number said is not accepted (C2 / C3 on the model path)', async () => {
    // "maska" keeps the line uncertain, so the text model is asked; it answers qty 2 from "Bill two-la".
    const { res, debug } = await run('Bill two-la Britannia fifty fifty maska', {
      llm: () => [{ name: 'add_items', args: { items: [{ shop_product_id: P5050, qty: 2, unit: 'pcs', spoken: 'Britannia fifty fifty maska', confidence: 0.8 }] } }],
    });
    expect(res.intents[0]).toEqual({ type: 'switch_bill', bill_no: 2 });
    expect(adds(res.intents)).toEqual([expect.objectContaining({ shop_product_id: P5050, qty: 1 })]);
    expect(debug.notes.join(' ')).toMatch(/bill number said/);
  });

  it('the model\'s quantity stays when the words said that number too ("Bill 2, Maggi rendu" style)', async () => {
    const { res } = await run('Bill two-la Britannia fifty fifty maska rendu', {
      llm: () => [{ name: 'add_items', args: { items: [{ shop_product_id: P5050, qty: 2, unit: 'pcs', spoken: 'Britannia fifty fifty maska rendu', confidence: 0.8 }] } }],
    });
    expect(adds(res.intents)).toEqual([expect.objectContaining({ shop_product_id: P5050, qty: 2 })]);
  });

  it('findNumberNamed: name numbers vs the quantity, one number word at a time', () => {
    const cat = shop();
    const nn = (t: string) => findNumberNamed(parseChunk(t), cat, scanAliases());
    expect(nn('Britannia fifty fifty rendu')).toMatchObject({ item: { shop_product_id: P5050 }, chunk: { quantity: { value: 2, explicit: true } } });
    expect(nn('Britannia fifty fifty one')).toMatchObject({ chunk: { quantity: { value: 1, explicit: true } } });
    expect(nn('rendu Britannia 50-50')).toMatchObject({ chunk: { quantity: { value: 2, explicit: true } } });
    expect(nn('Britannia 50 50 100 gram rendu')).toMatchObject({ chunk: { quantity: { value: 2, explicit: true } }, doubt: false });
    expect(nn('Britannia fifty fifty')).toMatchObject({ chunk: { quantity: { explicit: false } } });
    expect(nn('Britannia fifty fifty, one, two')).toMatchObject({ doubt: true });
    expect(nn('fifty fifty rendu')).toBeNull(); // no name word: not certain
    expect(nn('Parle-G fifty fifty')).toBeNull();
    expect(hasDoubledNumber('Parle-G fifty fifty')).toBe(true);
    expect(hasDoubledNumber('Parle-G fifty fifty one')).toBe(true);
    expect(hasDoubledNumber('Maggi twenty five')).toBe(false);
  });

  it('other numbered names: "5 Star", "7 Up"', () => {
    const extra: CatalogueItem[] = [
      { ...prodBritannia5050(), shop_product_id: 'sp-5star', product_id: 'p-5star', name: 'Cadbury 5 Star 40 g', brand: 'Cadbury', pack_size: 40, unit: 'g', gtin: null },
      { ...prodBritannia5050(), shop_product_id: 'sp-7up', product_id: 'p-7up', name: '7 Up 750 ml', brand: 'Pepsico', pack_size: 750, unit: 'ml', gtin: null },
    ];
    const cat = [...shop(), ...extra];
    const nn = (t: string) => findNumberNamed(parseChunk(t), cat, scanAliases());
    expect(nn('rendu five star')).toMatchObject({ item: { shop_product_id: 'sp-5star' }, chunk: { quantity: { value: 2 } } });
    expect(nn('seven up moonu')).toMatchObject({ item: { shop_product_id: 'sp-7up' }, chunk: { quantity: { value: 3 } } });
  });
});
