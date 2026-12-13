import { describe, expect, it } from 'vitest';

import type { Candidate, Command, Segment } from '../../contracts/lang.ts';
import type { CatalogueItem, Unit } from '../../contracts/types.ts';
import { FIXTURE_SHOP_ID, makeAliases, makeCatalogue } from '../__fixtures__/catalogue.ts';
import { buildMatcher, consonantSkeleton, matchSegment, phoneticKey, resolveLineQuantity } from '../match.ts';
import { echoBrandItems, scanAliases, scanCatalogue } from '../__fixtures__/scan-catalogue.ts';
import { normalisePhrase, parseChunk } from '../normalise.ts';
import { parseNumber, parseNumberToken } from '../numbers.ts';
import { HINDI_KEYWORDS, prenormalise, TAMIL_KEYWORDS, transliterateDevanagariWord, transliterateTamilWord } from '../prenormalise.ts';
import { segmentUtterance } from '../segment.ts';

const catalogue = makeCatalogue();
const aliases = makeAliases();
const matcher = buildMatcher(catalogue, aliases);

type ItemSeg = Extract<Segment, { type: 'item' }>;
const items = (segs: Segment[]): ItemSeg[] => segs.filter((s): s is ItemSeg => s.type === 'item');

/** Segment + match every item; returns the top candidate for each item in order. */
function run(text: string): { segs: Segment[]; cands: Candidate[][] } {
  const segs = segmentUtterance(text);
  return { segs, cands: items(segs).map((s) => matcher.match(s.chunk)) };
}
const top = (c: Candidate[]): string => c[0]?.shop_product_id ?? '(none)';

describe('numbers', () => {
  it('reads English / Tamil / Hindi number words and digits', () => {
    expect(['one', 'onnu', 'oru', 'ek'].map((w) => parseNumberToken(w))).toEqual([1, 1, 1, 1]);
    expect(['two', 'rendu', 'randu', 'irandu'].map((w) => parseNumberToken(w))).toEqual([2, 2, 2, 2]);
    expect(['three', 'moonu', 'teen'].map((w) => parseNumberToken(w))).toEqual([3, 3, 3]);
    expect(['four', 'naalu', 'chaar', 'char'].map((w) => parseNumberToken(w))).toEqual([4, 4, 4, 4]);
    expect(['five', 'anju', 'paanch', 'six', 'aaru', 'chhe', 'seven', 'ezhu', 'saat'].map((w) => parseNumberToken(w))).toEqual([5, 5, 5, 6, 6, 6, 7, 7, 7]);
    expect(['eight', 'ettu', 'aath', 'nine', 'onbadhu', 'nau', 'ten', 'pathu', 'das'].map((w) => parseNumberToken(w))).toEqual([8, 8, 8, 9, 9, 9, 10, 10, 10]);
    expect(['aadha', 'arai', 'half'].map((w) => parseNumberToken(w))).toEqual([0.5, 0.5, 0.5]);
    expect(['dedh', 'onnarai'].map((w) => parseNumberToken(w))).toEqual([1.5, 1.5]);
    expect(['paav', 'kaal', 'quarter'].map((w) => parseNumberToken(w))).toEqual([0.25, 0.25, 0.25]);
    expect(['dhai', 'rendarai'].map((w) => parseNumberToken(w))).toEqual([2.5, 2.5]);
    expect(parseNumberToken('2')).toBe(2);
    expect(parseNumberToken('1.5')).toBe(1.5);
    expect(parseNumberToken('sakkarai')).toBeNull();
  });

  it('treats "do" and "sava" as numbers only when asked', () => {
    expect(parseNumberToken('do')).toBeNull();
    expect(parseNumber('do', true)).toBe(2);
    expect(parseNumber('sava', true)).toBe(1.25);
  });
});

describe('normalise', () => {
  it('turns "rendu kilo sakkarai" into the contract example', () => {
    const c = parseChunk('rendu kilo sakkarai');
    expect(c.normalised).toBe('2 kg sakkarai');
    expect(c.product_phrase).toBe('sakkarai');
    expect(c.quantity).toEqual({ value: 2, unit: 'kg', explicit: true });
  });

  it('only reads "do" as a number before a unit or at the start before a product', () => {
    expect(parseChunk('do kilo cheeni').quantity).toEqual({ value: 2, unit: 'kg', explicit: true });
    expect(parseChunk('do Maggi').quantity).toEqual({ value: 2, unit: null, explicit: true });
    const verb = parseChunk('Maggi do');
    expect(verb.quantity.explicit).toBe(false);
    expect(verb.product_phrase).toBe('maggi');
    expect(parseChunk('do you have Fortune oil').product_phrase).toBe('fortune oil');
  });

  it('handles fractions, units and sizes', () => {
    expect(parseChunk('aadha kilo dal').quantity).toEqual({ value: 0.5, unit: 'kg', explicit: true });
    expect(parseChunk('dedh kilo dal').quantity.value).toBe(1.5);
    expect(parseChunk('paav kilo dal').quantity).toEqual({ value: 0.25, unit: 'kg', explicit: true });
    expect(parseChunk('sava kilo dal').quantity.value).toBe(1.25);
    expect(parseChunk('250 grams sugar').quantity).toEqual({ value: 250, unit: 'g', explicit: true });
    expect(parseChunk('Surf 500g').pack_size).toEqual({ value: 500, unit: 'g' });
    expect(parseChunk('chhota Surf').size_hint).toBe('smallest');
    expect(parseChunk('periya Surf').size_hint).toBe('largest');
    expect(parseChunk('Parle-G').product_phrase).toBe('parle g');
  });

  it('normalises alias phrases and chunks identically', () => {
    expect(normalisePhrase('Fortune WALA tel')).toBe(normalisePhrase('fortune tel'));
    expect(normalisePhrase('kilo-gram')).toBe('kg');
  });

  it('strips customer question words', () => {
    expect(parseChunk('Fortune oil irukka?').product_phrase).toBe('fortune oil');
    expect(parseChunk('Surf hai kya').product_phrase).toBe('surf');
    expect(parseChunk('how much Surf').product_phrase).toBe('surf');
  });
});

describe('segment', () => {
  it('splits bill commands and items in spoken order', () => {
    const segs = segmentUtterance('Bill 1, rendu kilo sakkarai, Fortune wala tel one litre');
    expect(segs.map((s) => s.type)).toEqual(['command', 'item', 'item']);
    expect(segs[0]).toMatchObject({ command: { kind: 'switch_bill', bill_no: 1 } });
    const [sugar, oil] = items(segs);
    expect(sugar?.chunk.quantity).toEqual({ value: 2, unit: 'kg', explicit: true });
    expect(oil?.chunk.quantity).toEqual({ value: 1, unit: 'l', explicit: true });
    expect(oil?.chunk.product_phrase).toBe('fortune tel');
  });

  it('recognises close / cancel / order_ready commands', () => {
    const cmd = (t: string) => (segmentUtterance(t)[0] as Extract<Segment, { type: 'command' }>).command;
    expect(cmd('Bill 2 close')).toEqual({ kind: 'close_bill', bill_no: 2 });
    expect(cmd('close bill 2')).toEqual({ kind: 'close_bill', bill_no: 2 });
    expect(cmd('close')).toEqual({ kind: 'close_bill', bill_no: null });
    expect(cmd('mudinjathu')).toEqual({ kind: 'close_bill', bill_no: null });
    expect(cmd('band karo')).toEqual({ kind: 'close_bill', bill_no: null });
    expect(cmd('Bill 2 cancel')).toEqual({ kind: 'cancel_bill', bill_no: 2 });
    expect(cmd('bill cancel')).toEqual({ kind: 'cancel_bill', bill_no: null });
    // Live fix 1: "cancel" alone names no bill: it is asked about, never a cancel.
    expect(cmd('cancel')).toEqual({ kind: 'remove_unclear' });
    expect(cmd('bill rendu')).toEqual({ kind: 'switch_bill', bill_no: 2 });
    expect(cmd('bill do')).toEqual({ kind: 'switch_bill', bill_no: 2 });
    expect(cmd('bill number 3')).toEqual({ kind: 'switch_bill', bill_no: 3 });
    expect(cmd('1234 ready')).toEqual({ kind: 'order_ready', order_code: '1234' });
    expect(cmd('order 4821 ready')).toEqual({ kind: 'order_ready', order_code: '4821' });
  });

  it('keeps "bill 2 kilo sugar" as an item quantity rather than a bill switch', () => {
    const segs = segmentUtterance('Bill 1, bill 2 kilo sugar');
    expect(segs).toHaveLength(2);
    expect(items(segs)[0]?.chunk.quantity.value).toBe(2);
  });

  it('splits "teen Maggi aur ek Amul doodh" into two chunks', () => {
    const segs = items(segmentUtterance('teen Maggi aur ek Amul doodh'));
    expect(segs.map((s) => s.chunk.product_phrase)).toEqual(['maggi', 'amul doodh']);
    expect(segs.map((s) => s.chunk.quantity.value)).toEqual([3, 1]);
  });

  it('splits on a number word starting a new item, without separators', () => {
    const segs = items(segmentUtterance('teen Maggi ek Amul doodh'));
    expect(segs).toHaveLength(2);
    const one = items(segmentUtterance('Fortune oil one litre'));
    expect(one).toHaveLength(1);
  });

  it('handles the multi-bill sequence', () => {
    const segs = segmentUtterance('Bill 1, rendu kilo sakkarai, Bill 2, chhota Surf, Bill 1 close');
    expect(segs.map((s) => (s.type === 'command' ? s.command.kind : 'item'))).toEqual([
      'switch_bill', 'item', 'switch_bill', 'item', 'close_bill',
    ]);
    expect(segs[4]).toMatchObject({ command: { bill_no: 1 } });
  });
});

describe('match', () => {
  it('rendu kilo sakkarai + Fortune tel one litre', () => {
    const { cands } = run('Bill 1, rendu kilo sakkarai, Fortune wala tel one litre');
    expect(top(cands[0] as Candidate[])).toBe('sp-sugar');
    expect(cands[0]?.[0]?.score).toBeGreaterThanOrEqual(0.9);
    expect(top(cands[1] as Candidate[])).toBe('sp-fortune1');
    expect(cands[1]?.[0]?.score).toBeGreaterThanOrEqual(0.9);
    expect(cands[1]?.[0]?.label).toBe('Fortune Sunflower Oil 1 L');
  });

  it('chhota Surf picks the smallest in-stock pack', () => {
    const { cands } = run('chhota Surf');
    expect(top(cands[0] as Candidate[])).toBe('sp-surf500'); // 100 g is out of stock
    expect(cands[0]?.[0]?.label).toBe('Surf Excel 500 g');
    expect(cands[0]?.[0]?.score).toBeGreaterThanOrEqual(0.9);
  });

  it('chhota Surf falls back to the next pack when the smallest is out of stock', () => {
    const cat: CatalogueItem[] = catalogue.map((i) => (i.shop_product_id === 'sp-surf500' ? { ...i, stock: 0 } : i));
    const m = buildMatcher(cat, aliases);
    const c = m.match(parseChunk('chhota Surf'));
    expect(c[0]?.shop_product_id).toBe('sp-surf1000');
    const big = buildMatcher(catalogue, aliases).match(parseChunk('bada Surf'));
    expect(big[0]?.shop_product_id).toBe('sp-surf1000');
  });

  it('laal Parle chaar → Parle-G small x4', () => {
    const { segs, cands } = run('laal Parle chaar');
    expect(items(segs)[0]?.chunk.quantity).toEqual({ value: 4, unit: null, explicit: true });
    expect(top(cands[0] as Candidate[])).toBe('sp-parle55');
    expect(cands[0]?.[0]?.source).toBe('alias_exact');
  });

  it('do kilo cheeni → sugar 2 kg; aadha kilo dal → toor dal 0.5 kg', () => {
    const a = run('do kilo cheeni');
    expect(top(a.cands[0] as Candidate[])).toBe('sp-sugar');
    expect(items(a.segs)[0]?.chunk.quantity).toEqual({ value: 2, unit: 'kg', explicit: true });
    const b = run('aadha kilo dal');
    expect(top(b.cands[0] as Candidate[])).toBe('sp-toor');
    expect(items(b.segs)[0]?.chunk.quantity.value).toBe(0.5);
    const sugar = catalogue.find((i) => i.shop_product_id === 'sp-sugar') as CatalogueItem;
    expect(resolveLineQuantity(items(a.segs)[0]?.chunk as never, sugar)).toEqual({ qty: 2, unit: 'kg' });
  });

  it('teen Maggi aur ek Amul doodh → Maggi x3, Amul milk x1', () => {
    const { segs, cands } = run('teen Maggi aur ek Amul doodh');
    expect(top(cands[0] as Candidate[])).toBe('sp-maggi');
    expect(top(cands[1] as Candidate[])).toBe('sp-amulmilk');
    expect(items(segs).map((s) => s.chunk.quantity.value)).toEqual([3, 1]);
  });

  it('Fortune oil irukka → Fortune candidates, flagged ambiguous', () => {
    const { cands } = run('Fortune oil irukka');
    const c = cands[0] as Candidate[];
    expect(c.slice(0, 2).map((x) => x.shop_product_id).sort()).toEqual(['sp-fortune1', 'sp-fortune5']);
    expect(c[0]?.score).toBeLessThan(0.75);
  });

  it('mixed Tamil-Hindi-English utterance', () => {
    const { segs, cands } = run('Bill 3, anju kilo arisi aur do packet Surf Excel, paav kilo namak, half litre paal');
    expect(segs[0]).toMatchObject({ command: { kind: 'switch_bill', bill_no: 3 } });
    expect(top(cands[0] as Candidate[])).toBe('sp-ponni');
    expect(cands[1]?.[0]?.label.startsWith('Surf Excel')).toBe(true);
    expect(items(segs)[1]?.chunk.quantity).toEqual({ value: 2, unit: 'pcs', explicit: true });
    expect(top(cands[2] as Candidate[])).toBe('sp-salt');
    expect(items(segs)[3]?.chunk.quantity).toEqual({ value: 0.5, unit: 'l', explicit: true });
    expect(['sp-amulmilk', 'sp-aavin']).toContain(top(cands[3] as Candidate[]));
  });

  it('ambiguous "Surf" gives two close candidates below the confidence threshold', () => {
    const { cands } = run('Surf');
    const c = cands[0] as Candidate[];
    expect(c.slice(0, 2).map((x) => x.shop_product_id).sort()).toEqual(['sp-surf1000', 'sp-surf500']);
    expect(Math.abs((c[0]?.score ?? 0) - (c[1]?.score ?? 0))).toBeLessThanOrEqual(0.1);
    expect(c[0]?.score).toBeLessThan(0.75);
    expect(c[1]?.score).toBeLessThan(0.75);
  });

  it('a spoken pack size disambiguates "Surf 1 kg"', () => {
    const c = matcher.match(parseChunk('Surf 1 kg'));
    expect(c[0]?.shop_product_id).toBe('sp-surf1000');
    expect(c[0]?.score).toBeGreaterThanOrEqual(0.9);
    expect((c[1]?.score ?? 0)).toBeLessThan(0.6);
  });

  it('1234 ready is an order_ready command, no items', () => {
    const segs = segmentUtterance('1234 ready');
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({ type: 'command', command: { kind: 'order_ready', order_code: '1234' } });
  });

  it('tolerates ASR-mangled spellings from the Wave 0 spike', () => {
    const sugar = run('randu kilo sakare');
    expect(top(sugar.cands[0] as Candidate[])).toBe('sp-sugar');
    expect(items(sugar.segs)[0]?.chunk.quantity).toEqual({ value: 2, unit: 'kg', explicit: true });
    expect(sugar.cands[0]?.[0]?.score).toBeGreaterThanOrEqual(0.9);
    expect(top(run('Cota Surf').cands[0] as Candidate[])).toBe('sp-surf500');
    expect(top(run('Maggie').cands[0] as Candidate[])).toBe('sp-maggi');
    expect(top(run('Amul dud').cands[0] as Candidate[])).toBe('sp-amulmilk');
  });

  it('real browser speech via Sarvam: "Ara kilo Surfexcel." (Wave 1.2)', () => {
    const r = run('Ara kilo Surfexcel.');
    const chunk = items(r.segs)[0]?.chunk;
    expect(chunk?.quantity).toEqual({ value: 0.5, unit: 'kg', explicit: true });
    expect(chunk?.product_phrase).toBe('surfexcel');
    expect(top(r.cands[0] as Candidate[])).toBe('sp-surf500');
  });

  it('phonetic keys collapse spelling variants', () => {
    expect(phoneticKey('sakkarai')).toBe(phoneticKey('sakare'));
    expect(phoneticKey('cheeni')).toBe(phoneticKey('chini'));
    expect(phoneticKey('doodh')).toBe(phoneticKey('dud'));
    expect(phoneticKey('Maggie')).toBe(phoneticKey('maggi'));
  });

  it('nonsense yields no confident candidate', () => {
    const c = matcher.match(parseChunk('blorp zxqv plimt'));
    expect(c.every((x) => x.score < 0.4)).toBe(true);
  });

  it('shop aliases beat global aliases', () => {
    const extra = [...aliases, { id: 'a-x', phrase: 'surf', language: 'en' as const, product_id: 'p-surf1000', shop_id: FIXTURE_SHOP_ID }];
    const c = matchSegment(parseChunk('Surf'), catalogue, extra);
    expect(c[0]?.shop_product_id).toBe('sp-surf1000');
    expect(c[0]?.score).toBeGreaterThanOrEqual(0.9);
    const t = matcher.match(parseChunk('annachi tel'));
    expect(t[0]?.shop_product_id).toBe('sp-goldwinner');
  });

  it('demotes items of the wrong dimension and caps at 5 candidates', () => {
    const c = matcher.match(parseChunk('rendu litre tel'));
    expect(c.length).toBeLessThanOrEqual(5);
    expect(c[0]?.label).toMatch(/Oil/);
    expect(matcher.match(parseChunk('oil'), { limit: 3 }).length).toBeLessThanOrEqual(3);
  });

  it('resolves quantities for packs and loose goods', () => {
    const f1 = catalogue.find((i) => i.shop_product_id === 'sp-fortune1') as CatalogueItem;
    const f5 = catalogue.find((i) => i.shop_product_id === 'sp-fortune5') as CatalogueItem;
    const dal = catalogue.find((i) => i.shop_product_id === 'sp-toor') as CatalogueItem;
    expect(resolveLineQuantity(parseChunk('Fortune oil one litre'), f1)).toEqual({ qty: 1, unit: 'pcs' });
    expect(resolveLineQuantity(parseChunk('do litre Fortune'), f1)).toEqual({ qty: 2, unit: 'pcs' });
    expect(resolveLineQuantity(parseChunk('5 litre Fortune'), f5)).toEqual({ qty: 1, unit: 'pcs' });
    expect(resolveLineQuantity(parseChunk('250 gram dal'), dal)).toEqual({ qty: 0.25, unit: 'kg' });
  });

  it('matches in well under 50 ms on a 150-item catalogue', () => {
    const big: CatalogueItem[] = [];
    for (let r = 0; r < 5; r++) {
      for (const it of catalogue) big.push({ ...it, shop_product_id: `${it.shop_product_id}-${r}`, product_id: `${it.product_id}-${r}`, name: r === 0 ? it.name : `${it.name} v${r}` });
    }
    const bigAliases = aliases.flatMap((a) => (a.product_id === 'p-surf500' ? [a, { ...a, id: `${a.id}-b`, product_id: 'p-surf500-1' }] : [a]));
    const m = buildMatcher(big.slice(0, 150), bigAliases);
    const chunk = parseChunk('randu kilo sakare Fortune oil');
    m.match(chunk);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) m.match(parseChunk('Amul dud'));
    const per = (performance.now() - t0) / 20;
    expect(per).toBeLessThan(50);
  });
});

// ---------------------------------------------------------------------------------------------
// Round 3: transcript pre-normaliser + "ASR torture" table (docs/round3-audit.md §4.7)
// ---------------------------------------------------------------------------------------------

const score = (phrase: string): number => matcher.match(parseChunk(phrase), { limit: 1 })[0]?.score ?? 0;
const pre = (text: string): string => prenormalise(text, { score }).text;

/** The whole language core, as the pipeline runs it: prenormalise -> segment -> match. */
function core(text: string): { text: string; commands: Command[]; items: { chunk: ItemSeg['chunk']; cands: Candidate[] }[] } {
  const normalised = pre(text);
  const segs = segmentUtterance(normalised);
  return {
    text: normalised,
    commands: segs.flatMap((s) => (s.type === 'command' ? [s.command] : [])),
    items: items(segs).map((s) => ({ chunk: s.chunk, cands: matcher.match(s.chunk) })),
  };
}

interface TortureItem {
  /** Expected top candidate: an id, or a prefix ending in "*" (any pack of the family). */
  top: string;
  qty?: number;
  unit?: Unit | null;
  minScore?: number;
}
interface TortureRow {
  input: string;
  commands?: Command[];
  items?: TortureItem[];
}

const SURF_SMALL: TortureItem = { top: 'sp-surf500', minScore: 0.85 };
const SUGAR_2KG: TortureItem = { top: 'sp-sugar', qty: 2, unit: 'kg', minScore: 0.9 };
const ONE_PARLE: TortureItem = { top: 'sp-parle*', qty: 1 };
const READY_4821: Command[] = [{ kind: 'order_ready', order_code: '4821' }];
const PICKUP_4821: Command[] = [{ kind: 'order_pickup', order_code: '4821' }];

const TORTURE: TortureRow[] = [
  { input: 'Bill to chhota Surf', commands: [{ kind: 'switch_bill', bill_no: 2 }], items: [SURF_SMALL] },
  { input: 'Bill too, chhota surf', commands: [{ kind: 'switch_bill', bill_no: 2 }], items: [SURF_SMALL] },
  { input: 'Bill for, oru Parle-G', commands: [{ kind: 'switch_bill', bill_no: 4 }], items: [ONE_PARLE] },
  { input: 'Bill to close', commands: [{ kind: 'close_bill', bill_no: 2 }], items: [] },
  { input: 'Bill won, rendu kilo sakkarai', commands: [{ kind: 'switch_bill', bill_no: 1 }], items: [SUGAR_2KG] },
  { input: 'Achhota Surf', commands: [], items: [SURF_SMALL] },
  { input: 'Oru Parleji', commands: [], items: [ONE_PARLE] },
  { input: 'orupaarleji', commands: [], items: [ONE_PARLE] },
  { input: 'दो किलो चीनी', commands: [], items: [SUGAR_2KG] },
  { input: 'बिल 2, छोटा सर्फ', commands: [{ kind: 'switch_bill', bill_no: 2 }], items: [SURF_SMALL] },
  { input: 'பில் ஒன்று, ரெண்டு கிலோ சக்கரை', commands: [{ kind: 'switch_bill', bill_no: 1 }], items: [SUGAR_2KG] },
  { input: 'order 4 8 2 1 ready', commands: READY_4821, items: [] },
  { input: 'Order four eight two one ready', commands: READY_4821, items: [] },
  { input: 'order 48 21 ready', commands: READY_4821, items: [] },
  { input: 'order 4821 is ready', commands: READY_4821, items: [] },
  { input: '4821 pickup', commands: PICKUP_4821, items: [] },
  { input: 'pickup 4821', commands: PICKUP_4821, items: [] },
  { input: 'rendu kilo sarkkarai', commands: [], items: [SUGAR_2KG] },
  {
    input: 'Bill 1, 2 kilo sugar, 3 Maggi',
    commands: [{ kind: 'switch_bill', bill_no: 1 }],
    items: [{ top: 'sp-sugar', qty: 2, unit: 'kg', minScore: 0.9 }, { top: 'sp-maggi', qty: 3, unit: null, minScore: 0.9 }],
  },
];

describe('ASR torture table (audit §4.7)', () => {
  it.each(TORTURE)('$input', (row) => {
    const out = core(row.input);
    expect(out.commands).toEqual(row.commands ?? []);
    expect(out.items).toHaveLength((row.items ?? []).length);
    (row.items ?? []).forEach((want, i) => {
      const got = out.items[i] as (typeof out.items)[number];
      const best = got.cands[0];
      if (want.top.endsWith('*')) expect(best?.shop_product_id.startsWith(want.top.slice(0, -1))).toBe(true);
      else expect(best?.shop_product_id).toBe(want.top);
      if (want.minScore !== undefined) expect(best?.score).toBeGreaterThanOrEqual(want.minScore);
      if (want.qty !== undefined) expect(got.chunk.quantity.value).toBe(want.qty);
      if (want.unit !== undefined) expect(got.chunk.quantity.unit).toBe(want.unit);
    });
  });

  it('"urpalage": no usable candidate from the matcher (the LLM rescue path takes it from here)', () => {
    const out = core('urpalage');
    expect(out.commands).toEqual([]);
    expect(out.items).toHaveLength(1);
    expect(out.items[0]?.cands[0]?.score ?? 0).toBeLessThan(0.5);
  });

  it('"4821" alone: no command, no product, never a plausible quantity', () => {
    const out = core('4821');
    expect(out.commands).toEqual([]);
    expect(out.items).toHaveLength(1);
    expect(out.items[0]?.chunk.product_phrase).toBe('');
    expect(out.items[0]?.cands).toEqual([]);
    expect(out.items[0]?.chunk.quantity).toEqual({ value: 4821, unit: null, explicit: true });
  });

  it('the digit joiner leaves real quantities alone', () => {
    expect(pre('Bill 1, 2 kilo sugar, 3 Maggi')).toBe('Bill 1, 2 kilo sugar, 3 Maggi');
    expect(pre('2 Maggi 3 Surf ready')).toBe('2 Maggi 3 Surf ready');
    expect(pre('1 2 3 4 Maggi')).toBe('1 2 3 4 Maggi'); // no order / ready / pickup / code word nearby
    expect(pre('order 4 8 2 ready')).toBe('order 4 8 2 ready'); // three digits: not a code
    expect(pre('order ready, Bill 1, 2 kilo sugar, 3 Maggi')).toBe('order ready, Bill 1, 2 kilo sugar, 3 Maggi');
  });
});

describe('prenormalise', () => {
  it('maps bill homophones only directly after bill / bil / pil / beel (+ optional number)', () => {
    expect(pre('Bill to')).toBe('Bill 2');
    expect(pre('bil too')).toBe('bil 2');
    expect(pre('pil tu')).toBe('bill 2');
    expect(pre('beel tow')).toBe('bill 2');
    expect(pre('Bill won')).toBe('Bill 1');
    expect(pre('bill van')).toBe('bill 1');
    expect(pre('Bill for')).toBe('Bill 4');
    expect(pre('bill fore')).toBe('bill 4');
    expect(pre('Bill free')).toBe('Bill 3');
    expect(pre('bill tree')).toBe('bill 3');
    expect(pre('Bill number to')).toBe('Bill 2');
    expect(pre('bill no for')).toBe('bill 4');
    expect(pre('pil rendu')).toBe('bill rendu');
    // Not after "bill": untouched.
    expect(pre('Surf for Bill 1')).toBe('Surf for Bill 1');
    expect(pre('too Maggi')).toBe('too Maggi');
    expect(pre('billing to Ravi')).toBe('billing to Ravi');
  });

  it('joins spoken or numeric digit runs into a 4-digit code next to order / ready / pickup / code words', () => {
    expect(pre('order 4 8 2 1 ready')).toBe('order 4821 ready');
    expect(pre('order 48 21 ready')).toBe('order 4821 ready');
    expect(pre('Order four eight two one ready')).toBe('Order 4821 ready');
    expect(pre('order naalu ettu rendu onnu ready')).toBe('order 4821 ready'); // Tamil digit words
    expect(pre('order chaar aath do ek tayar')).toBe('order 4821 tayar'); // Hindi digit words
    expect(pre('4 8 2 1 pickup')).toBe('4821 pickup');
    expect(pre('pickup 4, 8, 2, 1.')).toBe('pickup 4821.');
    expect(pre('code zero four two one')).toBe('code 0421');
    expect(pre('order number 4 8 2 1 ready')).toBe('order number 4821 ready');
  });

  it('keeps the 4 digits next to the context word when a bill number or quantity runs into the code', () => {
    // Review regression: the bill number made the run 5 digits, so the pickup was lost.
    expect(pre('Bill 2, 4 8 2 1 pickup')).toBe('Bill 2, 4821 pickup');
    expect(pre('Bill 3, Maggi 2, 4 8 2 1 pickup')).toBe('Bill 3, Maggi 2, 4821 pickup');
    expect(pre('pickup 4 8 2 1 2 Maggi')).toBe('pickup 4821 2 Maggi');
    // Adversarial: ordinary quantities next to order / ready words are never joined.
    expect(pre('Bill 1 order 2 Maggi')).toBe('Bill 1 order 2 Maggi');
    expect(pre('2 Maggi ready')).toBe('2 Maggi ready');
    expect(pre('ready 2 Maggi')).toBe('ready 2 Maggi');
    expect(pre('2 3 Maggi')).toBe('2 3 Maggi');
    expect(pre('2 3 4 5 6 Maggi')).toBe('2 3 4 5 6 Maggi');
    expect(pre('Bill 1, 2 kilo sugar, 3 Maggi')).toBe('Bill 1, 2 kilo sugar, 3 Maggi');
    expect(pre('Bill 2 Tata Tea Gold')).toBe('Bill 2 Tata Tea Gold');
  });

  it('splits a fused leading number word only when the remainder matches better', () => {
    expect(pre('orupaarleji')).toBe('oru paarleji');
    expect(pre('teenmaggie')).toBe('teen maggie');
    expect(pre('dosakkarai')).toBe('do sakkarai');
    // Without a scorer nothing is split; real words that merely start with a number word are kept.
    expect(prenormalise('orupaarleji').text).toBe('orupaarleji');
    expect(pre('doodh')).toBe('doodh');
    expect(pre('teenage')).toBe('teenage');
  });

  it('strips one stray leading vowel before a size word or a better-matching alias', () => {
    expect(prenormalise('achota Surf').text).toBe('chota Surf'); // size word: needs no scorer
    expect(pre('esurf')).toBe('surf');
    expect(pre('atta')).toBe('atta');
    expect(pre('aavin paal')).toBe('aavin paal');
    expect(pre('oil')).toBe('oil');
  });

  it('transliterates Devanagari (table-driven, final and medial schwa dropped)', () => {
    expect(transliterateDevanagariWord('नमक')).toBe('namak');
    expect(transliterateDevanagariWord('चीनी')).toBe('cheenee');
    expect(transliterateDevanagariWord('सर्फ')).toBe('sarph');
    expect(transliterateDevanagariWord('पारले')).toBe('paarle');
    expect(transliterateDevanagariWord('अदरक')).toBe('adrak');
    expect(transliterateDevanagariWord('नमकीन')).toBe('namkeen');
    expect(transliterateDevanagariWord('आटा')).toBe('aata');
    expect(transliterateDevanagariWord('मैगी')).toBe('maigee');
    expect(transliterateDevanagariWord('करो')).toBe('karo');
    expect(transliterateDevanagariWord('ज़ीरा')).toBe('zeera');
    expect(transliterateDevanagariWord('४८२१')).toBe('4821');
  });

  it('transliterates Tamil with voicing after nasals and between vowels', () => {
    expect(transliterateTamilWord('சக்கரை')).toBe('sakkarai');
    expect(transliterateTamilWord('அரிசி')).toBe('arisi');
    expect(transliterateTamilWord('பருப்பு')).toBe('paruppu');
    expect(transliterateTamilWord('வெங்காயம்')).toBe('vengaayam');
    expect(transliterateTamilWord('உப்பு')).toBe('uppu');
    expect(transliterateTamilWord('பால்')).toBe('paal');
    expect(transliterateTamilWord('சர்ஃப்')).toBe('sarf');
  });

  it('maps native-script keywords straight to canonical tokens', () => {
    expect(pre('பில் ஒன்று, ரெண்டு கிலோ சக்கரை')).toBe('bill 1, 2 kg sakkarai');
    expect(pre('அரை லிட்டர் பால், பத்து பாக்கெட் மேகி')).toBe('half litre paal, 10 packet megi');
    expect(pre('ஆர்டர் 4821 ரெடி')).toBe('order 4821 ready');
    expect(pre('பில் 2 க்ளோஸ்')).toBe('bill 2 close');
    expect(pre('बिल दो, एक किलो चीनी और तीन मैगी')).toBe('bill do, 1 kg cheenee aur 3 maigee');
    expect(pre('आधा लीटर दूध, दस पैकेट')).toBe('half litre doodh, 10 packet');
    expect(pre('ऑर्डर 4821 तैयार')).toBe('order 4821 ready');
    expect(pre('बिल 1 बंद करो')).toBe('bill 1 close karo');
    expect(Object.keys(TAMIL_KEYWORDS).length).toBeGreaterThanOrEqual(30);
    expect(Object.keys(HINDI_KEYWORDS).length).toBeGreaterThanOrEqual(30);
  });

  it('native-script utterances reach the same commands and items as romanised ones', () => {
    const hi = core('बिल दो, एक किलो चीनी और तीन मैगी');
    expect(hi.commands).toEqual([{ kind: 'switch_bill', bill_no: 2 }]);
    expect(hi.items.map((i) => top(i.cands))).toEqual(['sp-sugar', 'sp-maggi']);
    expect(hi.items.map((i) => i.chunk.quantity.value)).toEqual([1, 3]);
    const ta = core('ஆர்டர் 4821 ரெடி, பில் 2, ஒரு கிலோ அரிசி');
    expect(ta.commands).toEqual([{ kind: 'order_ready', order_code: '4821' }, { kind: 'switch_bill', bill_no: 2 }]);
    expect(top(ta.items[0]?.cands ?? [])).toBe('sp-ponni');
    expect(core('बिल 1 बंद करो').commands).toEqual([{ kind: 'close_bill', bill_no: 1 }]);
  });

  it('reports what it changed and keeps the raw transcript', () => {
    const r = prenormalise('Bill to, order 4 8 2 1 ready', { score });
    expect(r.raw).toBe('Bill to, order 4 8 2 1 ready');
    expect(r.text).toBe('Bill 2, order 4821 ready');
    expect(r.changes).toEqual(['bill_homophone', 'order_code']);
    expect(r.native_script).toBe(false);
    expect(prenormalise('दो किलो चीनी').native_script).toBe(true);
    expect(prenormalise('rendu kilo sakkarai', { score }).changes).toEqual([]);
  });
});

describe('round 3 normaliser and matcher changes', () => {
  it('knows the extra size words', () => {
    for (const w of ['achhota', 'chotta', 'chhotu', 'sinnadhu', 'chinnadhu']) expect(parseChunk(`${w} Surf`).size_hint).toBe('smallest');
    for (const w of ['periyadhu', 'badaa']) expect(parseChunk(`${w} Surf`).size_hint).toBe('largest');
    expect(parseChunk('Achhota Surf').product_phrase).toBe('surf');
  });

  it('treats to / too / for / la / ku / ka / ki / ko as fillers only at chunk edges', () => {
    expect(parseChunk('to chhota Surf').product_phrase).toBe('surf');
    expect(parseChunk('Surf ku').product_phrase).toBe('surf');
    expect(parseChunk('for Maggi ko').product_phrase).toBe('maggi');
    expect(parseChunk('too').normalised).toBe('');
    expect(segmentUtterance('too')).toEqual([]); // a stray "too" never becomes a product phrase
    // Inside a phrase the word is kept, so alias phrases still compare equal.
    expect(parseChunk('tata ka namak').product_phrase).toBe('tata ka namak');
    expect(normalisePhrase('kapde dhone ka powder')).toBe('kapde dhone ka powder');
  });

  it('phoneticKey keeps non-Latin text instead of silently dropping it', () => {
    expect(phoneticKey('சக்கரை')).not.toBe('');
    expect(phoneticKey('चीनी sugar')).toBe('चीनी sugar');
    expect(phoneticKey('Parle-G')).toBe('parle g');
  });

  it('prefix bonus: "parleji" matches "parle", "fortuneoil" matches Fortune', () => {
    const parle = matcher.match(parseChunk('parleji'));
    expect(parle[0]?.shop_product_id.startsWith('sp-parle')).toBe(true);
    expect(parle[0]?.score).toBeGreaterThanOrEqual(0.6);
    expect(matcher.match(parseChunk('fortuneoil'))[0]?.shop_product_id.startsWith('sp-fortune')).toBe(true);
    // Fewer than four characters of overlap earns nothing.
    expect(matcher.match(parseChunk('sur')).every((c) => c.source !== 'fuzzy')).toBe(true);
  });

  it('whole-chunk compact fuzzy pass catches joined + misspelt brands', () => {
    const c = matcher.match(parseChunk('serfexel'));
    expect(c[0]?.label.startsWith('Surf Excel')).toBe(true);
    expect(c[0]?.source).toBe('fuzzy');
    expect(c[0]?.score).toBeLessThanOrEqual(0.88);
  });
});

// ---------------------------------------------------------------------------------------------
// Round 3 stage 3: hands-free order loop, stock and briefing phrases (deterministic, no LLM)
// ---------------------------------------------------------------------------------------------

describe('segment: new voice commands', () => {
  const commandsOf = (text: string): Command[] => core(text).commands;
  const only = (text: string): Command => {
    const out = core(text);
    expect(out.items, text).toHaveLength(0);
    expect(out.commands, text).toHaveLength(1);
    return out.commands[0] as Command;
  };

  it.each([
    '4821 pickup',
    'pickup 4821',
    'bill 4821',
    'order 4821 kudunga',
    'order 4821 de do',
    // variants
    '4821 pick up',
    'pickup order 4821',
    'order number 4821 pickup',
    'order 4821 kodunga',
    'order 4821 dijiye',
    'Bill 4821.',
    '4821 bill podu',
    'order 4 8 2 1 de do',
    'four eight two one pickup',
    'pickup 48 21',
    'ஆர்டர் 4821 பிக்கப்',
  ])('pickup_order: "%s"', (text) => {
    expect(only(text)).toEqual({ kind: 'order_pickup', order_code: '4821' });
  });

  it.each([
    'order 4821 ready',
    '4821 ready',
    'ready 4821',
    'order 4821 redy',
    '4821 rdy',
    'order 4821 ready pannu',
    '4821 ready pannunga',
    'order 4821 ready karo',
    'order 4821 is ready',
    'order 4821 hai ready',
    '4821 aachu ready',
    'order 4821 tayar hai',
    'order 4 8 2 1 redy',
    'order naalu ettu rendu onnu ready pannu',
  ])('mark_order_ready: "%s"', (text) => {
    expect(only(text)).toEqual({ kind: 'order_ready', order_code: '4821' });
  });

  it('a bill number is still a bill, and "order 4821" alone is not a command', () => {
    expect(commandsOf('bill 4')).toEqual([{ kind: 'switch_bill', bill_no: 4 }]);
    expect(commandsOf('bill 4 close')).toEqual([{ kind: 'close_bill', bill_no: 4 }]);
    expect(commandsOf('order 4821')).toEqual([]);
    expect(commandsOf('4821 kudunga')).toEqual([]); // give-words count only after "order"
  });

  it.each([
    ['cash', 'cash', false],
    ['Cash.', 'cash', false],
    ['cash la', 'cash', false],
    ['UPI', 'upi', false],
    ['UPI vandhachu', 'upi', false],
    ['U P I vandhachu', 'upi', false],
    ['GPay aa gaya', 'upi', false],
    ['g pay', 'upi', false],
    ['phone pe done', 'upi', false],
    ['paid', 'upi', true],
    ['payment done', 'upi', true],
    ['panam vandhachu', 'upi', true],
    ['paid by cash', 'cash', false],
    ['credit', 'credit', false],
    ['kadan', 'credit', false],
    ['udhaar', 'credit', false],
    ['udhaar likho', 'credit', false],
    ['khata mein', 'credit', false],
    ['ok cash', 'cash', false],
  ] as const)('mark_paid: "%s" -> %s', (text, mode, inferred) => {
    expect(only(text)).toEqual({ kind: 'mark_paid', mode, inferred });
  });

  it('payment words inside an item phrase are not payments', () => {
    for (const text of ['cashew 2 packet', 'cash Maggi', 'credit card holder', 'payment', 'panam']) {
      expect(commandsOf(text).some((c) => c.kind === 'mark_paid'), text).toBe(false);
    }
  });

  it('"Bill 1 close, cash" and "Bill 1 close cash" close then pay', () => {
    const want: Command[] = [{ kind: 'close_bill', bill_no: 1 }, { kind: 'mark_paid', mode: 'cash', inferred: false }];
    expect(commandsOf('Bill 1 close, cash')).toEqual(want);
    expect(commandsOf('Bill 1 close cash')).toEqual(want);
    expect(commandsOf('4821 pickup, Bill 1 close, UPI vandhachu')).toEqual([
      { kind: 'order_pickup', order_code: '4821' },
      { kind: 'close_bill', bill_no: 1 },
      { kind: 'mark_paid', mode: 'upi', inferred: false },
    ]);
  });

  it.each([
    ['briefing', 'play'],
    ['Briefing.', 'play'],
    ['inniku enna', 'play'],
    ['inniku enna?', 'play'],
    ['innaiku enna irukku', 'play'],
    ['aaj ka hisaab', 'play'],
    ['aaj ka hisab', 'play'],
    ['morning briefing', 'play'],
    ["today's briefing", 'play'],
    ['briefing sollu', 'play'],
    ['aur batao', 'play'],
    ['stop', 'stop'],
    ['Stop.', 'stop'],
    ['chup', 'stop'],
    ['chup karo', 'stop'],
    ['niruthu', 'stop'],
    ['briefing stop', 'stop'],
  ] as const)('briefing: "%s" -> %s', (text, action) => {
    expect(only(text)).toEqual({ kind: 'briefing', action });
  });

  it('briefing phrases must be the whole phrase', () => {
    for (const text of ['stop Maggi', 'inniku enna vilai sakkarai', 'aaj ka special Maggi']) {
      expect(commandsOf(text).some((c) => c.kind === 'briefing'), text).toBe(false);
    }
  });
});

describe('segment: stock questions and stock receipts', () => {
  const roles = (text: string): { role: string | undefined; top: string; qty: number; phrase: string }[] =>
    items(segmentUtterance(pre(text))).map((s) => ({
      role: s.role,
      top: top(matcher.match(s.chunk)),
      qty: s.chunk.quantity.value,
      phrase: s.chunk.product_phrase,
    }));

  it.each([
    'Surf evlo irukku?',
    'Surf kitna bacha?',
    'how many Surf',
    // variants
    'Surf evvalavu irukku',
    'Surf kitna bacha hai',
    'Surf kitne bache hain',
    'how many Surf are left',
    'how much Surf is left',
    'how many Surf do we have',
    'Surf stock evlo',
    'Surf stock',
    'Surf evlo stock irukku',
  ])('query_stock: "%s"', (text) => {
    const out = roles(text);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ role: 'stock_query', phrase: 'surf' });
    expect(out[0]?.top.startsWith('sp-surf')).toBe(true);
    expect(core(text).commands).toEqual([]);
  });

  it('keeps size words and loose goods in a stock question', () => {
    expect(roles('chhota Surf evlo irukku')[0]).toMatchObject({ role: 'stock_query', top: 'sp-surf500' });
    expect(roles('sakkarai kitna bacha hai')[0]).toMatchObject({ role: 'stock_query', top: 'sp-sugar' });
    expect(roles('how much sugar is left')[0]).toMatchObject({ role: 'stock_query', top: 'sp-sugar' });
  });

  it('a price or availability question is not a stock count question', () => {
    expect(roles('Surf evlo')[0]?.role).toBeUndefined(); // "how much is Surf": price
    expect(roles('Fortune oil irukka')[0]?.role).toBeUndefined();
    expect(roles('how much is Surf')[0]?.role).toBeUndefined();
  });

  it.each([
    ['maal aaya, pathu Surf', 10],
    ['10 Surf aaya', 10],
    ['stock vandhachu 5 Surf', 5],
    // variants
    ['maal aa gaya, das Surf', 10],
    ['pathu Surf vandhachu', 10],
    ['stock aaya 10 Surf', 10],
    ['saaman aaya, 10 Surf', 10],
    ['sarakku vandhachu, pathu Surf', 10],
    ['stock add 10 Surf', 10],
    ['10 Surf received', 10],
  ] as const)('receive_stock: "%s"', (text, qty) => {
    const out = roles(text);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ role: 'receive_stock', phrase: 'surf', qty });
    expect(core(text).commands).toEqual([]);
  });

  it('"stock vandhachu 5 Fortune" keeps the product and the quantity', () => {
    expect(roles('stock vandhachu 5 Fortune')).toEqual([{ role: 'receive_stock', top: expect.stringMatching(/^sp-fortune/), qty: 5, phrase: 'fortune' }]);
  });

  it('a receipt carries over to the following pieces, until a bill command', () => {
    const out = roles('maal aaya, pathu chhota Surf, anju Maggi, Bill 1, oru Maggi');
    expect(out.map((o) => [o.role, o.top, o.qty])).toEqual([
      ['receive_stock', 'sp-surf500', 10],
      ['receive_stock', 'sp-maggi', 5],
      [undefined, 'sp-maggi', 1],
    ]);
  });

  it('"UPI vandhachu" is a payment, never a stock receipt', () => {
    expect(core('UPI vandhachu')).toMatchObject({ commands: [{ kind: 'mark_paid', mode: 'upi' }], items: [] });
    expect(roles('cash aaya')).toEqual([]);
  });

  it('ordinary items carry no role', () => {
    expect(roles('rendu kilo sakkarai, chhota Surf').map((o) => o.role)).toEqual([undefined, undefined]);
  });
});

describe('native-script aliases', () => {
  // What the hand-off asks the seed to add: the same words, in the script Sarvam may return them in.
  const extra = [
    { id: 'n-1', phrase: 'பார்லே ஜி', language: 'ta' as const, product_id: 'p-parle55', shop_id: null },
    { id: 'n-2', phrase: 'மேகி', language: 'ta' as const, product_id: 'p-maggi', shop_id: null },
    { id: 'n-3', phrase: 'ஃபார்ச்சூன் எண்ணெய்', language: 'ta' as const, product_id: 'p-fortune1', shop_id: null },
    { id: 'n-4', phrase: 'मैगी', language: 'hi' as const, product_id: 'p-maggi', shop_id: null },
    { id: 'n-5', phrase: 'फॉर्च्यून तेल', language: 'hi' as const, product_id: 'p-fortune1', shop_id: null },
  ];
  const native = buildMatcher(catalogue, [...aliases, ...extra]);
  const best = (text: string): Candidate | undefined => {
    const seg = items(segmentUtterance(prenormalise(text).text))[0];
    return seg ? native.match(seg.chunk)[0] : undefined;
  };

  it.each([
    ['ஒரு பார்லே ஜி', 'sp-parle55'],
    ['மூணு மேகி', 'sp-maggi'],
    ['ஃபார்ச்சூன் எண்ணெய் ஒரு லிட்டர்', 'sp-fortune1'],
    ['तीन मैगी', 'sp-maggi'],
    ['फॉर्च्यून तेल एक लीटर', 'sp-fortune1'],
  ])('"%s" is an exact, locked hit', (text, id) => {
    const c = best(text);
    expect(c?.shop_product_id).toBe(id);
    expect(c?.source).toBe('alias_exact');
    expect(c?.locked).toBe(true);
    expect(c?.score).toBeGreaterThanOrEqual(0.9);
  });

  it('without the alias the same words are only a fuzzy guess, below the fast-path bar', () => {
    const seg = items(segmentUtterance(prenormalise('ஃபார்ச்சூன் எண்ணெய் ஒரு லிட்டர்').text))[0];
    const c = seg ? matcher.match(seg.chunk)[0] : undefined;
    expect(c?.source ?? 'fuzzy').toBe('fuzzy');
    expect(c?.score ?? 0).toBeLessThan(0.9);
  });
});

describe('"do it" verb endings never become items (live test: "Bill close panniru" added Paneer)', () => {
  const phrases = ['Bill close panniru', 'Bill 1 close panniru', 'Bill one close pannidu', 'Bill 1 close pannunga', 'bill 2 close kar do', 'Bill 1 close pannikko', 'close panniru'];
  for (const p of phrases) {
    it(`"${p}" is only a close`, () => {
      const segs = segmentUtterance(prenormalise(p).text);
      expect(segs.filter((s) => s.type === 'item')).toEqual([]);
      const cmds = segs.filter((s) => s.type === 'command').map((s) => (s as Extract<Segment, { type: 'command' }>).command.kind);
      expect(cmds).toContain('close_bill');
    });
  }
  it('"Parle-G rendu add pannikkavo" keeps one item and no stray word', () => {
    const items = segmentUtterance(prenormalise("Parle-G rendu add pannikkavo").text).filter((s) => s.type === 'item');
    expect(items).toHaveLength(1);
  });
});


describe('compound numbers (scan webcam test: "Twenty five more" was read as 20)', () => {
  it('a tens word followed by a 1..9 word is their sum', () => {
    expect(parseChunk('twenty five').quantity).toEqual({ value: 25, unit: null, explicit: true });
    expect(parseChunk('thirty two Maggi').quantity.value).toBe(32);
    expect(parseChunk('irupathu anju packet').quantity).toEqual({ value: 25, unit: 'pcs', explicit: true });
    expect(parseChunk('Milk pickies twenty five more').quantity.value).toBe(25);
    expect(normalisePhrase('ninety nine')).toBe('99');
    // "three hundred" was read as 3 (then 100): a stock write of 3 for 300.
    expect(parseChunk('three hundred').quantity.value).toBe(300);
    expect(parseChunk('rendu nooru packet').quantity).toEqual({ value: 200, unit: 'pcs', explicit: true });
    expect(parseChunk('hundred').quantity.value).toBe(100);
  });

  it('never merges across a comma, a filler or digits; "fifty fifty" stays two numbers', () => {
    expect(parseChunk('twenty, five').normalised).toBe('20 5');
    expect(parseChunk('twenty and five').normalised).toBe('20 5');
    expect(parseChunk('20 5').normalised).toBe('20 5');
    expect(parseChunk('fifty fifty').normalised).toBe('50 50');
    expect(parseChunk('twenty twenty').normalised).toBe('20 20');
    expect(parseChunk('ten five').normalised).toBe('10 5');
  });

  it('both the counter and scan segmenters get the compound quantity', () => {
    const counter = items(segmentUtterance('Maggi twenty five'));
    expect(counter.map((s) => s.chunk.quantity.value)).toEqual([25]);
    const scan = items(segmentUtterance('twenty five Parle-G', { scan: true }));
    expect(scan.map((s) => [s.role, s.chunk.quantity.value])).toEqual([['receive_stock', 25]]);
    // Across a piece boundary they are two numbers.
    expect(items(segmentUtterance('Maggi twenty, five')).map((s) => s.chunk.quantity.value)).toEqual([20, 5]);
  });
});

describe('sound tie-breaker (scan webcam test: "Britannia Milk Pickies" got a 5-way question)', () => {
  const shop = [...scanCatalogue(), ...echoBrandItems()];
  const withAliases = buildMatcher(shop, scanAliases());
  const noAliases = buildMatcher(shop, []);
  const MANGLED = ['Britannia Milk Pickies', 'Milk Biggies', 'Britannia Milk Biggies', "Milk Biki's", 'milkbikis', 'milk bikies'];

  it('consonantSkeleton: b~p, k~g~c~q, s~z, d~t, v~w, vowels, doubles and a trailing s are equal', () => {
    for (const t of ['Milk Bikis', 'Milk Biggies', 'milk pickies', 'milkbikis', "Milk Biki's", 'MILK BIKIES']) expect(consonantSkeleton(t)).toBe('mlkbk');
    expect(consonantSkeleton('Britannia Milk Bikis')).toBe(consonantSkeleton('Britannia Milk Pickies'));
    expect(consonantSkeleton('Dalda')).toBe(consonantSkeleton('Talta'));
    expect(consonantSkeleton('Milk')).toBe('mlk');
  });

  for (const t of MANGLED) {
    it(`"${t}" -> Britannia Milk Bikis 100 g, locked (with and without the seed aliases)`, () => {
      for (const m of [withAliases, noAliases]) {
        const c = m.match(parseChunk(t));
        expect(c[0]).toMatchObject({ shop_product_id: 'sp-bikis', locked: true });
      }
    });
  }

  it('"Milk" alone still offers the milks (no lock without the alias); "milk packets" never picks Milk Bikis', () => {
    for (const t of ['Milk', 'milk packets']) {
      const c = noAliases.match(parseChunk(t));
      expect(c[0]?.locked).toBeUndefined();
      expect(c.map((x) => x.shop_product_id)).toEqual(expect.arrayContaining(['sp-aavin', 'sp-taaza', 'sp-gold']));
      expect(withAliases.match(parseChunk(t))[0]?.shop_product_id).not.toBe('sp-bikis');
    }
  });

  it('two packs of one product share a skeleton, so the tie-breaker never picks a pack', () => {
    const c = noAliases.match(parseChunk('Parle-G'));
    expect(c.slice(0, 2).map((x) => x.shop_product_id).sort()).toEqual(['sp-parle130', 'sp-parle800']);
    expect(c.every((x) => !x.locked)).toBe(true);
  });
});

describe('scan sheet filler words (scan webcam test: "Indha barcode-ukku" became an unknown item)', () => {
  const scanItems = (t: string) =>
    items(segmentUtterance(prenormalise(t).text, { scan: true })).map((s) => ({ role: s.role, phrase: s.chunk.product_phrase, qty: s.chunk.quantity.explicit ? s.chunk.quantity.value : null, deictic: s.deictic === true }));

  it('barcode phrases point at the scanned item and never form an item', () => {
    expect(scanItems('Indha barcode-ukku pathu milk packets add pannikko.')).toEqual([{ role: 'receive_stock', phrase: 'milk', qty: 10, deictic: false }]);
    for (const t of ['idhu barcode', 'indha barcode ku', 'indha barcode kku', 'this barcode', 'barcode', 'is barcode ko', 'is barcode pe', 'for this barcode']) {
      expect(scanItems(t)).toEqual([{ role: 'receive_stock', phrase: '', qty: null, deictic: true }]);
    }
    expect(scanItems('is barcode mein das')).toEqual([{ role: 'receive_stock', phrase: '', qty: 10, deictic: true }]);
  });

  it('"new stock", "more", "add … to this barcode", "add those to" are filler; the number stays', () => {
    expect(scanItems('Twenty five more new stock add to this barcode.')).toEqual([{ role: 'receive_stock', phrase: '', qty: 25, deictic: true }]);
    expect(scanItems('Milk pickies twenty five more add to this barcode.')).toEqual([{ role: 'receive_stock', phrase: 'milk pickies', qty: 25, deictic: false }]);
    expect(scanItems('Add those to Britannia Milk Biggies.')).toEqual([{ role: 'receive_stock', phrase: 'britannia milk biggies', qty: null, deictic: false }]);
    expect(scanItems('these')).toEqual([{ role: 'receive_stock', phrase: '', qty: null, deictic: true }]);
  });

  it('"X new stock" / "X stock add" is a receipt of X in the scan sheet, and (reliability fix 4) at the counter too', () => {
    expect(scanItems("Milk Biki's new stock.")).toEqual([{ role: 'receive_stock', phrase: 'milk biki s', qty: null, deictic: false }]);
    expect(scanItems('Surf stock add')).toEqual([{ role: 'receive_stock', phrase: 'surf', qty: null, deictic: false }]);
    // Was 'stock_query' at the counter ("Amul butter … new stock tin" answered a stock count in production).
    expect(items(segmentUtterance("Milk Biki's new stock.")).map((s) => s.role)).toEqual(['receive_stock']);
    expect(items(segmentUtterance('Surf stock evlo irukku')).map((s) => s.role)).toEqual(['stock_query']);
    expect(items(segmentUtterance('new stock evlo irukku Surf')).map((s) => s.role)).toEqual(['stock_query']);
    // A real stock question still is one in the scan sheet.
    expect(scanItems('Surf evlo irukku')).toEqual([{ role: 'stock_query', phrase: 'surf', qty: null, deictic: false }]);
  });

  it('a rate "for this barcode" stays a rate with no product (the scanned item); the counter is unchanged', () => {
    const segs = segmentUtterance('ninety rupees for this barcode', { scan: true });
    expect(segs).toMatchObject([{ type: 'item', role: 'set_price', price_paise: 9000, chunk: { product_phrase: '' } }]);
    expect(items(segmentUtterance('idha add panniko, pathu vandhu iruku', { scan: true }))).toMatchObject([{ role: 'receive_stock', deictic: true, chunk: { quantity: { value: 10 } } }]);
    // Counter: "barcode" is not special.
    expect(items(segmentUtterance('indha barcode ukku pathu Maggi')).map((s) => s.chunk.product_phrase)).toContain('indha barcode ukku');
  });
});
