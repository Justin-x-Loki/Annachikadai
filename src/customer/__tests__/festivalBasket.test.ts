import { describe, expect, it } from 'vitest';

import { FESTIVAL_BASKETS, festivalName, matchBasket, pickFestival } from '../festivalBasket';

const pongal = { name: 'Pongal', name_ta: 'பொங்கல்', name_hi: 'पोंगल', festival_date: '2027-01-14' };
const diwali = { name: 'Diwali', name_ta: null, name_hi: null, festival_date: '2027-10-29' };

describe('pickFestival', () => {
  it('picks the earliest upcoming festival within 45 days', () => {
    expect(pickFestival([diwali, pongal], '2026-12-13')).toEqual({ festival: pongal, days: 32 });
    expect(pickFestival([pongal], '2027-01-14')?.days).toBe(0);
  });
  it('ignores past festivals and those more than 45 days away', () => {
    expect(pickFestival([pongal], '2027-01-15')).toBeNull();
    expect(pickFestival([pongal], '2026-11-29')).toBeNull(); // 46 days
    expect(pickFestival([pongal], '2026-11-30')?.days).toBe(45);
    expect(pickFestival([], '2026-12-13')).toBeNull();
  });
  it('names the festival in the UI language with an English fallback', () => {
    expect(festivalName(pongal, 'ta')).toBe('பொங்கல்');
    expect(festivalName(pongal, 'hi')).toBe('पोंगल');
    expect(festivalName(diwali, 'ta')).toBe('Diwali');
  });
});

const ci = (id: string, name: string, sku?: string | null) => ({ shop_product_id: id, name, sku });

describe('matchBasket', () => {
  it('matches the Pongal basket by SKU in basket order, max 6', () => {
    const cat = [
      ci('oil', 'Fortune Sunflower Oil 1 L', 'fortune-sunflower-1l'),
      ci('oil5', 'Fortune Sunflower Oil 5 L', 'fortune-sunflower-5l'),
      ci('jag', 'Jaggery (loose)', 'jaggery-loose'),
      ci('rice', 'Ponni Raw Rice (loose)', 'rice-ponni-loose'),
      ci('dal', 'Moong Dal (loose)', 'moong-dal-loose'),
      ci('sug', 'Sugar (loose)', 'sugar-loose'),
      ci('cash', 'Cashew Nuts (loose)', 'cashew-loose'),
      ci('ghee', 'Aavin Ghee 200 ml', 'aavin-ghee-200ml'),
      ci('soap', 'Lux Soap', 'lux-soap'),
    ];
    expect(matchBasket('Pongal', cat).map((c) => c.shop_product_id)).toEqual([
      'jag',
      'rice',
      'dal',
      'sug',
      'cash',
      'ghee',
    ]);
    expect(matchBasket('pongal', cat.slice(0, 3)).map((c) => c.shop_product_id)).toEqual([
      'jag',
      'oil',
    ]);
  });
  it('falls back to name keywords when no SKU is loaded', () => {
    const cat = [
      ci('j', 'Jaggery (loose)'),
      ci('g1', 'Aavin Ghee 200 ml'),
      ci('g2', 'Amul Ghee 1 L'),
      ci('o', 'Fortune Sunflower Oil 1 L'),
    ];
    expect(matchBasket('Pongal', cat).map((c) => c.shop_product_id)).toEqual([
      'j',
      'g1',
      'g2',
      'o',
    ]);
  });
  it('has no items for a festival without a basket', () => {
    expect(FESTIVAL_BASKETS.diwali).toBeUndefined();
    expect(matchBasket('Diwali', [ci('j', 'Jaggery', 'jaggery-loose')])).toEqual([]);
  });
});
