import { describe, expect, it } from 'vitest';

import { pickNearby, rupees, type ShopOffer } from '../nearbyShops';

const offer = (
  shop_id: string,
  price: number,
  stock: number,
  extra: Partial<ShopOffer> = {},
): ShopOffer => ({
  shop_id,
  shop_name: `Shop ${shop_id}`,
  area: 'T. Nagar',
  is_test: false,
  price_paise: price,
  stock,
  expires_on: null,
  expiry_qty: null,
  ...extra,
});
const today = '2026-12-13';

describe('pickNearby', () => {
  it('keeps other shops with stock, cheapest first, at most 2', () => {
    const out = pickNearby(
      [offer('here', 100, 5), offer('a', 180, 3), offer('b', 167, 1), offer('c', 175, 9)],
      'here',
      today,
    );
    expect(out.map((o) => o.shop_id)).toEqual(['b', 'c']);
  });
  it('drops zero stock, fully expired stock and test shops', () => {
    const out = pickNearby(
      [
        offer('zero', 100, 0),
        offer('expired', 110, 4, { expires_on: '2026-12-10' }),
        offer('part', 150, 4, { expires_on: '2026-12-10', expiry_qty: 1 }),
        offer('today', 160, 2, { expires_on: '2026-12-13' }),
        offer('test', 90, 4, { is_test: true }),
      ],
      'here',
      today,
    );
    expect(out.map((o) => o.shop_id)).toEqual(['part', 'today']);
  });
  it('is empty when no other shop has it', () => {
    expect(pickNearby([offer('here', 100, 5)], 'here', today)).toEqual([]);
  });
});

describe('rupees', () => {
  it('formats whole and part rupees', () => {
    expect(rupees(16700)).toBe('₹167');
    expect(rupees(4650)).toBe('₹46.50');
  });
});
