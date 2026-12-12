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

const BILL = { mode: 'scan', scan_target: 'bill' } as const;
const STOCK = { mode: 'scan', scan_target: 'stock' } as const;

describe('fix 3: scan sheet, target bill: pointing words, confident conflicts only', () => {
  it('B1 "Indha item pathu add pannikko bill two-kku." -> switch_bill 2 + 50-50 x10', async () => {
    const { res } = await run('Indha item pathu add pannikko bill two-kku.', { ctx: BILL, barcode: GTIN });
    expect(res.intents).toEqual([{ type: 'switch_bill', bill_no: 2 }, { type: 'add_items', items: [expect.objectContaining({ shop_product_id: P5050, qty: 10 })] }]);
  });

  it('B2 "Idha paatha add pannikko." -> "How many?" for 50-50 (never a guessed 10, no conflict)', async () => {
    const { res } = await run('Idha paatha add pannikko.', { ctx: BILL, barcode: GTIN });
    expect(res.intents).toEqual([expect.objectContaining({ type: 'ask_clarification', question: 'How many?', options: [{ shop_product_id: P5050, label: 'Britannia 50-50 100 pcs' }], then: 'add_items' })]);
    expect(asks(res.intents)[0]!.qty).toBeUndefined();
  });

  for (const said of ['idhu rendu', 'this one, rendu', 'these two', 'yeh wala do packet', 'isko rendu add pannu', 'idhai rendu podu', 'rendu bill-la podu', 'ivan rendu', 'this item two', 'add pannunga rendu', 'two daalo']) {
    it(`pointing / filler words: "${said}" -> 50-50 x2`, async () => {
      const { res } = await run(said, { ctx: BILL, barcode: GTIN });
      expect(adds(res.intents), said).toEqual([expect.objectContaining({ shop_product_id: P5050, qty: 2 })]);
    });
  }

  it('"this one" alone is not a quantity: "How many?"', async () => {
    const { res } = await run('add this one', { ctx: BILL, barcode: GTIN });
    expect(asks(res.intents)[0]).toMatchObject({ question: 'How many?' });
  });

  it('the barcode item\'s own words agree ("Britannia fifty fifty rendu", "Britannia rendu"): added', async () => {
    for (const said of ['Britannia fifty fifty rendu', 'Britannia rendu', 'Britannia 50-50 two']) {
      const { res } = await run(said, { ctx: BILL, barcode: GTIN });
      expect(adds(res.intents), said).toEqual([expect.objectContaining({ shop_product_id: P5050, qty: 2 })]);
    }
  });

  it('words that confidently name ANOTHER item still raise the conflict question, nothing added', async () => {
    for (const said of ['Parle-G rendu', 'Good Day pathu', 'Tata Salt Lite rendu', 'Amul butter rendu']) {
      const { res } = await run(said, { ctx: BILL, barcode: GTIN });
      expect(adds(res.intents), said).toEqual([]);
      expect(asks(res.intents)[0]?.question, said).toBe('The barcode and what you said do not match. Which one is it?');
    }
  });

  it('K1 "Indha barcode-la irukkiradha bill onnukku add pannippom." in the STOCK sheet: one line, nothing written', async () => {
    const { res } = await run('Indha barcode-la irukkiradha bill onnukku add pannippom.', { ctx: STOCK, barcode: GTIN });
    expect(res.intents).toEqual([expect.objectContaining({ type: 'ask_clarification', question: 'This camera is for receiving stock. To add to a bill, open the camera from the bill page.', options: [] })]);
  });

  it('K1 in the BILL sheet (fix 6 opens it from the bill page): bill 1, "How many?" for 50-50', async () => {
    const { res } = await run('Indha barcode-la irukkiradha bill onnukku add pannippom.', { ctx: BILL, barcode: GTIN });
    expect(res.intents).toEqual([expect.objectContaining({ type: 'ask_clarification', question: 'How many?', options: [{ shop_product_id: P5050, label: 'Britannia 50-50 100 pcs' }], bill_no: 1 })]);
  });

  it('K2 "Britannia fifty fifty, link this barcode to Britannia fifty fifty." (stock sheet, already linked): says so, asks how many', async () => {
    const { res } = await run('Britannia fifty fifty, link this barcode to Britannia fifty fifty.', { ctx: STOCK, barcode: GTIN });
    expect(res.intents).toEqual([expect.objectContaining({ type: 'ask_clarification', question: 'This barcode is already saved for this item. How many came in?', options: [{ shop_product_id: P5050, label: 'Britannia 50-50 100 pcs' }], then: 'receive_stock' })]);
  });

  it('K2 with a barcode the shop does not know: the 50-50 question carries it (the app saves it with the receipt)', async () => {
    const { res } = await run('Britannia fifty fifty, link this barcode to Britannia fifty fifty.', { ctx: STOCK, barcode: '8901234567890' });
    expect(res.intents).toEqual([expect.objectContaining({ question: 'How many came in?', options: [{ shop_product_id: P5050, label: 'Britannia 50-50 100 pcs' }], gtin: '8901234567890' })]);
  });

  it('stock sheet: "Britannia fifty fifty pathu" is received into the 50-50 (not a doubt, not Good Day)', async () => {
    const { res } = await run('Britannia fifty fifty pathu', { ctx: STOCK });
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: P5050, qty: 10 }] }]);
  });
});

describe('fix 4: stock receipts by voice', () => {
  it('S1 "Amul butter two hundred gram new stock tin." -> "How many came in?" for Amul Butter 200 g (nothing written)', async () => {
    const { res } = await run('Amul butter two hundred gram new stock tin.');
    expect(res.intents).toEqual([expect.objectContaining({ type: 'ask_clarification', question: 'How many came in?', options: [{ shop_product_id: 'sp-butter200', label: 'Amul Butter 200 g' }], then: 'receive_stock' })]);
    expect(asks(res.intents)[0]!.qty).toBeUndefined();
  });

  it('S2 "Amul Fresh Paneer two hundred gram pathu quantity vandhirukku, update pannikko." -> receive x10 only', async () => {
    const { res } = await run('Amul Fresh Paneer two hundred gram pathu quantity vandhirukku, update pannikko.');
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-paneer200', qty: 10 }] }]);
  });

  const ten = [
    'Amul Fresh Paneer 200 g ten quantity vandhuchu',
    'Amul Fresh Paneer 200 g quantity pathu vandhurukku',
    'Amul Fresh Paneer two hundred gram pathu number vandhu irukku',
    'Amul Fresh Paneer 200 g ten nos came',
    'Amul Fresh Paneer 200 g pathu pieces aaya',
    'Amul Fresh Paneer 200 g ten pcs arrived',
    'Amul Fresh Paneer 200 g dus peti aa gaya',
    'Amul Fresh Paneer 200 g dus packet received',
    'Amul Fresh Paneer 200 g pathu vandhirukku, note pannikko',
    'Amul Fresh Paneer 200 g pathu vandhirukku, stock update',
    'Amul Fresh Paneer 200 g dus aaya, update kar do',
    'Amul Fresh Paneer 200 g pathu vandhirukku, add pannikko',
    'Amul Fresh Paneer 200 g ten came in',
  ];
  for (const t of ten) {
    it(`"${t}" -> receive Paneer 200 g x10, nothing else`, async () => {
      const { res } = await run(t);
      expect(res.intents, t).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-paneer200', qty: 10 }] }]);
    });
  }

  it('a pack size alone is never the quantity: "Amul butter 200 gram vandhuchu" asks', async () => {
    for (const t of ['Amul butter two hundred gram vandhuchu', 'Amul butter 200 g aaya', 'Amul Fresh Paneer 200 g new stock']) {
      const { res } = await run(t);
      expect(types(res.intents), t).toEqual(['ask_clarification']);
      expect(asks(res.intents)[0]!.question, t).toBe('How many came in?');
    }
  });

  it('"X new stock" without a number: a receipt question for X (was query_stock)', async () => {
    const { res } = await run('Amul Fresh Paneer new stock');
    expect(res.intents).toEqual([expect.objectContaining({ question: 'How many came in?', options: [{ shop_product_id: 'sp-paneer200', label: 'Amul Fresh Paneer 200 g' }] })]);
  });

  it('stock questions stay questions', async () => {
    for (const t of ['Amul Fresh Paneer evlo irukku', 'Amul Fresh Paneer kitna hai', 'how many Amul Fresh Paneer', 'Amul Fresh Paneer stock evlo']) {
      const { res } = await run(t);
      expect(types(res.intents), t).toEqual(['query_stock']);
    }
  });

  it('"tin" is never a quantity in a receipt; a clear "teen" is', async () => {
    const tin = await run('Amul Fresh Paneer 200 g tin vandhuchu');
    expect(types(tin.res.intents)).toEqual(['ask_clarification']);
    const teen = await run('Amul Fresh Paneer 200 g teen aaya');
    expect(teen.res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-paneer200', qty: 3 }] }]);
  });

  it('loose goods keep their measure as the quantity', async () => {
    const loose: CatalogueItem = { ...prodBritannia5050(), shop_product_id: 'sp-sugar', product_id: 'p-sugar', name: 'Sugar', brand: null, pack_size: null, unit: 'kg', is_loose: true, gtin: null };
    const { res } = await run('sugar anju kilo vandhuchu', { extra: [loose] });
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-sugar', qty: 5 }] }]);
  });

  it('scan sheet: the same receipt phrases', async () => {
    const { res } = await run('Amul Fresh Paneer two hundred gram pathu quantity vandhirukku, update pannikko.', { ctx: STOCK });
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-paneer200', qty: 10 }] }]);
  });
});

describe('fix 4: an unparsed remainder never lets a receipt be written', () => {
  it('"Amul Fresh Paneer 200 g pathu vandhirukku, kaalaiyila paarunga" -> "How many came in?" with 10 carried, no other question', async () => {
    const { res } = await run('Amul Fresh Paneer 200 g pathu vandhirukku, kaalaiyila paarunga');
    expect(res.intents).toEqual([expect.objectContaining({ type: 'ask_clarification', question: 'How many came in?', options: [{ shop_product_id: 'sp-paneer200', label: 'Amul Fresh Paneer 200 g' }], qty: 10, then: 'receive_stock' })]);
  });

  it('a second product attempt WITH a number is not a remainder: the clear receipt is written, the other asked', async () => {
    const { res } = await run('maal aaya, pathu Amul Fresh Paneer 200 g, anju xqzv');
    expect(res.intents[0]).toEqual({ type: 'receive_stock', items: [{ shop_product_id: 'sp-paneer200', qty: 10 }] });
  });
});

describe('expiry / damage / discount talk never adds a bill line (audit addendum)', () => {
  const EXP = 'To set an expiry date, say it when stock comes in, or use the Stock screen.';
  const OFF = 'Discounts, offers and damaged stock are not supported by voice yet. Nothing was added.';
  const cases: [string, string][] = [
    ['Maggi expire aagiduchu', EXP],
    ['Maggi expiry date 15 January', EXP],
    ['Parle-G expired', EXP],
    ['Parle-G kaalavadhi mudinjiduchu', EXP],
    ['Surf 5 rupees discount', OFF],
    ['Maggi pathu kammi pannu', OFF],
    ['2 vaangina 1 free', OFF],
    ['naalu Maggi damage', OFF],
    ['Parle-G kettu pochu', OFF],
    ['Parle-G offer podu', OFF],
    ['Maggi thallupadi', OFF],
    ['Maggi pe chhoot do', OFF],
  ];
  const maggi: CatalogueItem = { ...prodBritannia5050(), shop_product_id: 'sp-maggi', product_id: 'p-maggi', name: 'Maggi Noodles 70 g', brand: 'Maggi', pack_size: 70, unit: 'g', price_paise: 1400, gtin: '8901058000016' };
  const surf: CatalogueItem = { ...prodBritannia5050(), shop_product_id: 'sp-surf', product_id: 'p-surf', name: 'Surf Excel 500 g', brand: 'Surf', pack_size: 500, unit: 'g', price_paise: 6500, gtin: null };
  for (const [said, q] of cases) {
    for (const [where, ctx] of [['counter', {}], ['scan stock', STOCK]] as const) {
      it(`${where}: "${said}" -> no add_items, one honest line`, async () => {
        const llm: Llm = () => [{ name: 'add_items', args: { items: [{ shop_product_id: 'sp-maggi', qty: 1, unit: 'pcs', spoken: 'Maggi', confidence: 0.9 }] } }];
        const { res } = await run(said, { ctx, extra: [maggi, surf], llm });
        expect(types(res.intents), said).not.toContain('add_items');
        if (where === 'counter') expect(asks(res.intents).map((a) => a.question), said).toContain(q);
      });
    }
  }

  // Finale item 7: in production Maggi is out of stock and the model answered this with a stock
  // question, so the reply was "Maggi …: out of stock" after 4 s.
  describe('answered without the model, also when the item is out of stock', () => {
    const none = { ...maggi, stock: 0 };
    const stockAnswer: Llm = () => [{ name: 'query_stock', args: { shop_product_ids: ['sp-maggi'] } }];
    it.each(cases)('"%s"', async (said, q) => {
      const { res, fm } = await run(said, { extra: [none, { ...surf, stock: 0 }], llm: stockAnswer });
      expect(fm.llmCalls()).toBe(0);
      expect(res).toMatchObject({ fast_path: true, model: null, echo_text: q });
      expect(res.intents).toEqual([expect.objectContaining({ type: 'ask_clarification', question: q, options: [] })]);
    });

    it.each([['ta', 'காலாவதி தேதியை'], ['hi', 'एक्सपायरी डेट']] as const)('%s', async (language, words) => {
      const { res, fm } = await run('Maggi expire aagiduchu', { extra: [none], llm: stockAnswer, language });
      expect(fm.llmCalls()).toBe(0);
      expect(res.echo_text).toContain(words);
    });

    it('a bill named in it becomes the active one; a close said with a discount is not done', async () => {
      const a = await run('Bill 2, Maggi expire aagiduchu', { extra: [none], llm: stockAnswer });
      expect(a.res.intents).toEqual([{ type: 'switch_bill', bill_no: 2 }, expect.objectContaining({ question: EXP })]);
      const b = await run('Surf 5 rupees discount, bill close', { extra: [surf], llm: stockAnswer });
      expect(types(b.res.intents)).toEqual(['ask_clarification']);
    });

    it('not touched: stock questions, the expiring list, receipts with or without their date', async () => {
      const opts = { extra: [none], llm: stockAnswer };
      expect(types((await run('Maggi Noodles evlo iruku', opts)).res.intents)).toEqual(['query_stock']);
      expect((await run('Maggi Noodles stock kammi-ya irukka', opts)).res.echo_text).not.toContain(OFF);
      expect(types((await run('enna expire aagudhu', opts)).res.intents)).toEqual(['query_expiring']);
      expect((await run('pathu Maggi Noodles vandhuruku, expiry March', opts)).res.intents).toEqual([
        { type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10, expiry: expect.stringMatching(/^2027-03-/) }] },
      ]);
      expect((await run('pathu Maggi Noodles vandhuruku, expiry theriyala', opts)).res.echo_text).not.toContain(EXP);
    });
  });

  it('scan bill sheet: "Maggi damage rendu" with the Maggi barcode adds nothing', async () => {
    const { res } = await run('Maggi damage rendu', { ctx: BILL, barcode: '8901058000016', extra: [maggi] });
    expect(types(res.intents)).not.toContain('add_items');
    expect(asks(res.intents).map((a) => a.question)).toContain(OFF);
  });

  it('ta / hi lines', async () => {
    expect((await run('Maggi expire aagiduchu', { extra: [maggi], language: 'ta' })).res.echo_text).toContain('காலாவதி தேதியை');
    expect((await run('naalu Maggi damage', { extra: [maggi], language: 'hi' })).res.echo_text).toContain('कुछ नहीं जोड़ा');
  });

  it('still working: expiring questions, a receipt with an expiry, "bill free" = bill 3, plain sales', async () => {
    for (const t of ['enna expire aagudhu', 'expiry list kaattu', 'which items expired']) {
      const { res } = await run(t, { extra: [maggi] });
      expect(types(res.intents), t).toEqual(['query_expiring']);
    }
    const r = await run('maal aaya pathu Maggi Noodles expiry March', { extra: [maggi] });
    expect(r.res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10, expiry: expect.stringMatching(/^2027-03-/) }] }]);
    const b = await run('bill free Maggi Noodles rendu', { extra: [maggi] });
    expect(b.res.intents).toEqual([{ type: 'switch_bill', bill_no: 3 }, { type: 'add_items', items: [expect.objectContaining({ shop_product_id: 'sp-maggi', qty: 2 })] }]);
    const sale = await run('rendu Maggi Noodles', { extra: [maggi] });
    expect(types(sale.res.intents)).toEqual(['add_items']);
  });
});

describe('fix 5 (merged into the voice new item card): context.new_item.values', () => {
  const U = '8901234567890'; // a barcode no item of the shop has
  const CARD = { name: 'Britannia 50-50', brand: 'Britannia', gtin: U };
  const open = (values: Record<string, unknown>, ask?: 'name' | 'qty' | 'price') => ({ new_item: { card: true, ...(ask ? { ask } : {}), values } });
  const fails: Llm = () => new Response(JSON.stringify({ error: { message: 'down' } }), { status: 502 });
  const N1 = 'Hundred grams pack each cost rupees ten rupees, totally ten quantity.';
  const card = (intents: readonly Intent[]) => {
    expect(intents).toHaveLength(1);
    expect(intents[0]!.type).toBe('add_product');
    return intents[0] as Extract<Intent, { type: 'add_product' }>;
  };

  for (const [where, ctx] of [['counter', {}], ['scan sheet (voice-opened or chip-tapped card)', STOCK]] as const) {
    for (const ask of [undefined, 'qty', 'price'] as const) {
      it(`N1 at the ${where}, card asked ${ask ?? 'nothing'}: pack 100 g, rate ₹10, qty 10 on the SAME card (model down: deterministic)`, async () => {
        const { res } = await run(N1, { ctx: { ...ctx, ...open(CARD, ask) }, llm: fails });
        expect(card(res.intents)).toMatchObject({ name: 'Britannia 50-50', pack_size: 100, unit: 'g', price_paise: 1000, qty: 10, gtin: U, needs_confirm: true });
      });
    }
  }

  it('N1, model answering (it repeats the card name unsaid): merged, name kept', async () => {
    const llm: Llm = () => [{ name: 'report_new_item', args: { name: 'Britannia 50-50', brand: 'Britannia', pack_size: 100, unit: 'g', rate_rupees: 10, mrp_rupees: null, qty: 10, is_loose: false, expiry_phrase: null } }];
    const { res, fm } = await run(N1, { ctx: open(CARD, 'qty'), llm });
    expect(fm.llmCalls()).toBe(1);
    expect(card(res.intents)).toMatchObject({ name: 'Britannia 50-50', pack_size: 100, unit: 'g', price_paise: 1000, qty: 10, gtin: U });
    expect(res.model).toBe('m');
  });

  it('N1 step 1 then step 2 (scan sheet, unknown barcode): one card, then the same card filled', async () => {
    const one = await run('New item Britannia fifty fifty add this to the same barcode as in screen.', { ctx: STOCK, barcode: U, llm: fails });
    const first = card(one.res.intents);
    expect(first).toMatchObject({ name: 'Britannia 50-50', gtin: U });
    const two = await run(N1, { ctx: { ...STOCK, ...open({ name: first.name, brand: first.brand, gtin: first.gtin, pack_size: 1, unit: 'pcs' }, 'qty') }, barcode: U, llm: fails });
    expect(card(two.res.intents)).toMatchObject({ name: 'Britannia 50-50', pack_size: 100, unit: 'g', price_paise: 1000, qty: 10, gtin: U });
  });

  it('a bare answer keeps the fast, model-free path (only the field said); the barcode rides along', async () => {
    const { res, fm } = await run('irupathu packet', { ctx: open(CARD, 'qty'), llm: fails });
    expect(fm.llmCalls()).toBe(0);
    expect(card(res.intents)).toMatchObject({ name: '', qty: 20, gtin: U });
    const price = await run('pathu rubai', { ctx: open(CARD, 'price'), llm: fails });
    expect(price.fm.llmCalls()).toBe(0);
    expect(card(price.res.intents)).toMatchObject({ name: '', price_paise: 1000 });
  });

  it('unsaid values stay (typed values included), said values overwrite', async () => {
    const { res } = await run('pack 200 gram, pathu packet', { ctx: open({ ...CARD, price_paise: 2500, pack_size: 100, unit: 'g' }), llm: fails });
    expect(card(res.intents)).toMatchObject({ price_paise: 2500, pack_size: 200, unit: 'g', qty: 10, gtin: U });
  });

  for (const said of ['100 grams', 'hundred grams pack', '100 g']) {
    it(`"${said}" is a 100 g pack, never pcs (asked qty: not a quantity)`, async () => {
      const { res } = await run(said, { ctx: open({ ...CARD, pack_size: 1, unit: 'pcs' }, 'qty'), llm: fails });
      expect(card(res.intents)).toMatchObject({ pack_size: 100, unit: 'g', name: 'Britannia 50-50' });
      expect(card(res.intents).qty ?? null).toBeNull();
    });
  }

  it('"ara kilo" is a half-kilo pack on the card', async () => {
    const { res } = await run('ara kilo', { ctx: open(CARD, 'qty'), llm: fails });
    expect(card(res.intents)).toMatchObject({ name: 'Britannia 50-50', pack_size: 0.5, unit: 'kg', is_loose: false, gtin: U });
    expect(card(res.intents).qty ?? null).toBeNull();
  });

  it('expiry said while the card is open is kept on the card', async () => {
    const { res } = await run('expiry 31 march 2027', { ctx: open({ ...CARD, qty: 10 }, 'price'), llm: fails });
    expect(card(res.intents)).toMatchObject({ expiry: '2027-03-31', qty: 10, gtin: U });
  });

  for (const said of ['seri', 'ok', 'confirm pannu', 'save', 'add pannu', 'haan', 'theek hai', 'yes', 'cancel', 'vendaam', 'venda', 'nahi', 'rehne do', 'close']) {
    it(`"${said}": nothing read, no model call (the app confirms / closes the card itself)`, async () => {
      const { res, fm } = await run(said, { ctx: open({ ...CARD, pack_size: 100, unit: 'g', price_paise: 1000, qty: 10 }) });
      expect(fm.llmCalls()).toBe(0);
      expect(res.intents).toEqual([]);
    });
  }

  it('a clearly different new item replaces the card (barcode kept)', async () => {
    const { res } = await run('pudhu item Tiger biscuit, anju rubai, irupadhu packet', { ctx: open({ ...CARD, price_paise: 2500 }, 'qty'), llm: fails });
    expect(card(res.intents)).toMatchObject({ name: 'Tiger biscuit', price_paise: 500, qty: 20, gtin: U });
  });

  it('the same new item said again fills the same card', async () => {
    const { res } = await run('new item Britannia fifty fifty, pathu rubai', { ctx: open(CARD, 'qty'), llm: fails });
    expect(card(res.intents)).toMatchObject({ name: 'Britannia 50-50', price_paise: 1000, gtin: U });
  });

  it('a bill command while the card is open is read as usual (the card stays open in the app)', async () => {
    for (const ask of ['name', 'qty', 'price', undefined] as const) {
      const { res } = await run('Bill 1 close', { ctx: open(CARD, ask) });
      expect(res.intents.some((i) => i.type === 'add_product')).toBe(false);
      expect(types(res.intents)).toContain('close_bill');
    }
  });

  it('the bill sheet ignores a card; a malformed card field is dropped, never a 400', async () => {
    const bill = await run('rendu', { ctx: { ...BILL, ...open(CARD, 'qty') }, barcode: GTIN });
    expect(types(bill.res.intents)).toEqual(['add_items']);
    const bad = VoiceRequestSchema.parse({ text: 'x', mode: 'owner', shop_id: SHOP_ID, context: { open_bills: [], new_item: { card: true, ask: 'size', values: { name: 'A', unit: 'tons', price_paise: -4 } } } });
    expect(bad.context.new_item).toEqual({ card: true, values: { name: 'A' } });
  });
});
