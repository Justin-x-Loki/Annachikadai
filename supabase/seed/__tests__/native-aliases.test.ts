// The native-script seed aliases must survive normalisePhrase and resolve against the real seed
// catalogue (shop 1) through the same prenormalise -> segment -> match path the voice function uses.
import { describe, expect, it } from 'vitest';

import type { Segment } from '@shared/contracts/lang.ts';
import type { Alias, CatalogueItem } from '@shared/contracts/types.ts';
import { buildMatcher } from '@shared/lang/match.ts';
import { prenormalise } from '@shared/lang/prenormalise.ts';
import { segmentUtterance } from '@shared/lang/segment.ts';

import { ALIASES, DEMO_SHOP_IDS, PRODUCTS, buildShopProducts, normalisePhrase } from '../index.ts';

const shop = DEMO_SHOP_IDS[0];
const bySku = new Map(PRODUCTS.map((p) => [p.sku, p]));
const catalogue: CatalogueItem[] = buildShopProducts()
  .filter((r) => r.shop_id === shop)
  .map((r) => {
    const p = bySku.get(r.sku)!;
    return {
      shop_product_id: `sp-${r.sku}`,
      product_id: `p-${r.sku}`,
      name: p.name,
      brand: p.brand,
      category: p.category,
      pack_size: p.pack_size,
      unit: p.unit,
      is_loose: p.is_loose,
      price_paise: r.price_paise,
      mrp_paise: p.mrp_paise,
      stock: r.stock,
      reorder_level: r.reorder_level,
    };
  });
const aliases: Alias[] = ALIASES.map((a, i) => ({
  id: `a-${i}`,
  phrase: a.phrase,
  language: a.language,
  product_id: `p-${a.sku}`,
  shop_id: null,
}));
const matcher = buildMatcher(catalogue, aliases);

type ItemSeg = Extract<Segment, { type: 'item' }>;
function best(text: string) {
  const seg = segmentUtterance(prenormalise(text).text).filter((s): s is ItemSeg => s.type === 'item')[0];
  return seg ? matcher.match(seg.chunk) : [];
}

describe('native-script seed aliases', () => {
  it('normalisePhrase keeps Tamil and Devanagari vowel signs', () => {
    expect(normalisePhrase('பார்லே ஜி')).toBe('பார்லே ஜி');
    expect(normalisePhrase('पारले-जी')).toBe('पारले जी');
    expect(normalisePhrase("Fortune WALA tel!")).toBe('fortune wala tel');
  });

  it('every native-script alias targets a seeded product', () => {
    const native = ALIASES.filter((a) => /[ऀ-ॿ஀-௿]/u.test(a.phrase));
    expect(native.length).toBe(28);
    for (const a of native) expect(bySku.has(a.sku), a.sku).toBe(true);
  });

  it.each([
    ['ஒரு பார்லே ஜி', 'sp-parle-g-130g'],
    ['மூணு மேகி', 'sp-maggi-masala-70g'],
    ['ரெண்டு கிலோ சக்கரை', 'sp-sugar-loose'],
    ['ஃபார்ச்சூன் எண்ணெய் ஒரு லிட்டர்', 'sp-fortune-sunflower-1l'],
    ['சின்ன சர்ஃப்', 'sp-surf-excel-500g'],
    ['दो किलो चीनी', 'sp-sugar-loose'],
    ['तीन मैगी', 'sp-maggi-masala-70g'],
    ['पारले जी', 'sp-parle-g-130g'],
    ['छोटा सर्फ', 'sp-surf-excel-500g'],
    ['फॉर्च्यून तेल एक लीटर', 'sp-fortune-sunflower-1l'],
  ])('"%s" is an exact, locked hit', (text, id) => {
    const c = best(text)[0];
    expect(c?.shop_product_id).toBe(id);
    expect(c?.locked).toBe(true);
    expect(c?.score).toBeGreaterThanOrEqual(0.9);
  });

  it('bare Surf in script ties the two packs, like the romanised alias', () => {
    const ids = best('சர்ஃப்').slice(0, 2).map((c) => c.shop_product_id).sort();
    expect(ids).toEqual(['sp-surf-excel-1kg', 'sp-surf-excel-500g']);
  });
});
