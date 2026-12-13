import { describe, expect, it } from 'vitest';

import type { BriefingFestival } from '@/lib/rpcTypes.ts';

import { festivalBannerView, festivalKey, type FestivalRow } from '../festivalBanner.ts';

const item = (sku: string, name: string, stock: number, uplift: number, unit: 'kg' | 'pcs' = 'kg', is_loose = true) => ({
  shop_product_id: sku,
  sku,
  name,
  unit,
  is_loose,
  uplift,
  last_year_qty: 0,
  normal_fortnight_qty: 0,
  expected_need: 0,
  stock,
});

const pongal: BriefingFestival = {
  name: 'Pongal',
  name_ta: 'பொங்கல்',
  name_hi: 'पोंगल',
  date: '2027-01-14',
  days_away: 32,
  last_year_from: '2026-01-04',
  last_year_to: '2026-01-14',
  items: [
    item('jaggery-loose', 'Jaggery (loose)', 7, 2.96),
    item('sugar-loose', 'Sugar', 12, 2.1),
    item('moong-dal-loose', 'Moong Dal', 0, 2),
    item('cashew-loose', 'Cashew', 1, 1.6),
    item('ghee', 'Aavin Ghee 500 ml', 3, 1.5, 'pcs', false),
  ],
};
const rows: FestivalRow[] = [
  { name: 'Pongal', name_ta: 'பொங்கல்', name_hi: 'पोंगल', festival_date: '2027-01-14' },
  { name: 'Tamil New Year', name_ta: 'தமிழ் புத்தாண்டு', name_hi: 'तमिल नव वर्ष', festival_date: '2027-04-14' },
];
const base = { rows, handled: [], nextDismissed: [], lang: 'en' as const, today: '2026-12-13' };

describe('festival banner view', () => {
  it('shows the nearest briefing festival with its top item and +N more', () => {
    const v = festivalBannerView({ ...base, briefing: { festivals: [pongal] } });
    expect(v.next).toBeNull();
    expect(v.main?.head).toBe('Pongal in 32 days');
    expect(v.main?.more).toBe(4);
    expect(v.main?.items[0]).toEqual({ name: 'Jaggery', left: '7 kg left', uplift: '3' });
    expect(v.main?.items[2].left).toBe('none left');
    expect(v.main?.items[4].left).toBe('3 packs left');
  });

  it('uses the Tamil festival and item names', () => {
    const v = festivalBannerView({ ...base, lang: 'ta', briefing: { festivals: [pongal] } });
    expect(v.main?.head).toContain('பொங்கல்');
    expect(v.main?.items[0].name).toBe('வெல்லம்');
  });

  it('after Done shows the next event from the table', () => {
    const v = festivalBannerView({ ...base, briefing: { festivals: [pongal] }, handled: [festivalKey('Pongal', '2027-01-14')] });
    expect(v.main).toBeNull();
    expect(v.next?.key).toBe(festivalKey('Tamil New Year', '2027-04-14'));
    expect(v.next?.text).toMatch(/^Next: Tamil New Year, 14 Apr/);
  });

  it('no festival in briefing range: only the Next line; dismissed: nothing', () => {
    const v = festivalBannerView({ ...base, briefing: { festivals: [] } });
    expect(v.main).toBeNull();
    expect(v.next?.text).toMatch(/^Next: Pongal/);
    const gone = festivalBannerView({ ...base, briefing: { festivals: [] }, nextDismissed: [festivalKey('Pongal', '2027-01-14')] });
    expect(gone).toEqual({ main: null, next: null });
  });

  it('nothing when empty or everything is past / handled', () => {
    expect(festivalBannerView({ ...base, rows: [], briefing: null })).toEqual({ main: null, next: null });
    expect(festivalBannerView({ ...base, today: '2027-05-01', briefing: null })).toEqual({ main: null, next: null });
    const both = [festivalKey('Pongal', '2027-01-14'), festivalKey('Tamil New Year', '2027-04-14')];
    expect(festivalBannerView({ ...base, handled: both, briefing: { festivals: [pongal] } })).toEqual({ main: null, next: null });
  });

  it('a festival with no flagged items still shows, without +N more', () => {
    const v = festivalBannerView({ ...base, briefing: { festivals: [{ ...pongal, days_away: 1, items: [] }] } });
    expect(v.main?.head).toBe('Pongal is tomorrow');
    expect(v.main?.more).toBe(0);
  });
});
