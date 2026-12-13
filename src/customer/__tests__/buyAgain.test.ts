import { describe, expect, it } from 'vitest';

import { t } from '@/lib/i18n';

import { buildBuyAgain, buyAgainLine, cycleDays, daysBetween, indiaDate } from '../buyAgain';

const item = (pid: string, category: string) => ({
  shop_product_id: `sp-${pid}`,
  product_id: pid,
  category,
  name: pid,
});
const en = (k: Parameters<typeof t>[0], v?: Record<string, string | number>) => t(k, v, 'en');

describe('cycleDays', () => {
  it('uses the per-category table with a 14-day default', () => {
    expect(cycleDays('dairy')).toBe(2);
    expect(cycleDays('bakery')).toBe(3);
    expect(cycleDays('snacks')).toBe(7);
    expect(cycleDays('staples')).toBe(14);
    expect(cycleDays('pulses')).toBe(14);
    expect(cycleDays('oil')).toBe(14);
    expect(cycleDays('personal-care')).toBe(30);
    expect(cycleDays('detergent')).toBe(30);
    expect(cycleDays('Dairy ')).toBe(2);
    expect(cycleDays('spices')).toBe(14);
    expect(cycleDays(null)).toBe(14);
  });
});

describe('dates', () => {
  it('reads order time in India time and counts whole days', () => {
    expect(indiaDate('2026-12-12T20:00:00Z')).toBe('2026-12-13');
    expect(daysBetween('2026-12-08', '2026-12-13')).toBe(5);
    expect(daysBetween('2026-12-14', '2026-12-13')).toBe(0);
  });
});

describe('buildBuyAgain', () => {
  const today = '2026-12-13';
  const catalogue = [
    item('milk', 'dairy'),
    item('rice', 'staples'),
    item('soap', 'personal-care'),
    item('chips', 'snacks'),
  ];

  it('is empty without history or without a catalogue match', () => {
    expect(buildBuyAgain([], catalogue, today)).toEqual([]);
    expect(
      buildBuyAgain([{ product_id: 'x', ordered_at: '2026-12-01T05:00:00Z' }], catalogue, today),
    ).toEqual([]);
  });

  it('keeps the last order per product, due first, then newest first', () => {
    const out = buildBuyAgain(
      [
        { product_id: 'milk', ordered_at: '2026-12-13T04:00:00Z' }, // today, dairy: not due
        { product_id: 'milk', ordered_at: '2026-12-01T04:00:00Z' },
        { product_id: 'rice', ordered_at: '2026-11-20T04:00:00Z' }, // 23 days: due
        { product_id: 'soap', ordered_at: '2026-12-10T04:00:00Z' }, // 3 of 30: not due
        { product_id: 'chips', ordered_at: '2026-12-06T04:00:00Z' }, // 7 of 7: due
      ],
      catalogue,
      today,
    );
    expect(out.map((e) => [e.item.product_id, e.due, e.days_ago])).toEqual([
      ['chips', true, 7],
      ['rice', true, 23],
      ['milk', false, 0],
      ['soap', false, 3],
    ]);
  });

  it('caps the list at 6', () => {
    const many = Array.from({ length: 9 }, (_, i) => item(`p${i}`, 'oil'));
    const purchases = many.map((m, i) => ({
      product_id: m.product_id,
      ordered_at: `2026-12-0${i + 1}T04:00:00Z`,
    }));
    expect(buildBuyAgain(purchases, many, today)).toHaveLength(6);
  });
});

describe('buyAgainLine', () => {
  it('says running low when due, else how long it lasts', () => {
    expect(buyAgainLine({ days_ago: 5, cycle: 2, due: true }, en)).toBe(
      'Bought 5 days ago · you may be running low',
    );
    expect(buyAgainLine({ days_ago: 0, cycle: 2, due: false }, en)).toBe(
      'Bought today · lasts about 2 days',
    );
    expect(buyAgainLine({ days_ago: 1, cycle: 14, due: false }, en)).toBe(
      'Bought yesterday · lasts about 14 days',
    );
  });
});
