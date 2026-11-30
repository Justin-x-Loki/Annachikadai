import { describe, expect, it } from 'vitest';

import type { Candidate, Segment } from '../../contracts/lang.ts';
import type { CatalogueItem } from '../../contracts/types.ts';
import { FIXTURE_SHOP_ID, makeAliases, makeCatalogue } from '../__fixtures__/catalogue.ts';
import { buildMatcher, matchSegment, phoneticKey, resolveLineQuantity } from '../match.ts';
import { normalisePhrase, parseChunk } from '../normalise.ts';
import { parseNumber, parseNumberToken } from '../numbers.ts';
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
    expect(cmd('cancel')).toEqual({ kind: 'cancel_bill', bill_no: null });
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
