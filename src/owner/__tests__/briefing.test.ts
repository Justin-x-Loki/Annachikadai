import type { Language } from '@shared/contracts/types.ts';
import { describe, expect, it } from 'vitest';

import type { Briefing, BriefingStockItem } from '@/lib/rpcTypes.ts';

import { BRIEFING_MAX_WORDS, buildBriefingScript, countWords, festivalLines, toSpeech, upliftText } from '../briefing.ts';

const stock = (sku: string, name: string, n: number, over: Partial<BriefingStockItem> = {}): BriefingStockItem => ({
  shop_product_id: `sp-${sku}`,
  sku,
  name,
  unit: 'pcs',
  is_loose: false,
  stock: n,
  reorder_level: 6,
  ...over,
});

const base: Briefing = {
  shop_id: 'shop',
  generated_at: '2026-12-09T03:00:00Z',
  today: '2026-12-09',
  yesterday: { date: '2026-12-08', total_paise: 3064675, bill_count: 44 },
  out_of_stock_count: 2,
  out_of_stock: [stock('maggi-masala-70g', 'Maggi Masala 70 g', 0), stock('aavin-curd-500g', 'Aavin Curd 500 g', 0)],
  low_stock_count: 1,
  low_stock: [stock('jaggery-loose', 'Jaggery (loose)', 4, { unit: 'kg', is_loose: true, reorder_level: 10 })],
  pending_orders: 2,
  ready_orders: 0,
  festivals: [
    {
      name: 'Pongal',
      name_ta: 'பொங்கல்',
      name_hi: 'पोंगल',
      date: '2027-01-14',
      days_away: 36,
      last_year_from: '2026-01-10',
      last_year_to: '2026-01-16',
      items: [
        {
          shop_product_id: 'sp-jaggery',
          sku: 'jaggery-loose',
          name: 'Jaggery (loose)',
          unit: 'kg',
          is_loose: true,
          uplift: 2.96,
          last_year_qty: 57,
          normal_fortnight_qty: 38.5,
          expected_need: 57,
          stock: 4,
        },
        {
          shop_product_id: 'sp-ghee',
          sku: 'amul-ghee-1l',
          name: 'Amul Ghee 1 L',
          unit: 'pcs',
          is_loose: false,
          uplift: 2.8,
          last_year_qty: 28,
          normal_fortnight_qty: 20,
          expected_need: 28,
          stock: 26,
        },
      ],
    },
  ],
};

const LANGS: Language[] = ['en', 'ta', 'hi'];

describe('buildBriefingScript', () => {
  it('ends on the festival line, word for word', () => {
    const s = buildBriefingScript(base, 'en');
    expect(s.text.endsWith('Pongal is in 36 days. Last year you sold 3× the jaggery. You have 4 kg.')).toBe(true);
    expect(s.text).toBe(
      'Good morning. Yesterday: ₹30,646.75 from 44 bills. Out of stock: Maggi Masala 70 g, Aavin Curd 500 g. ' +
        'Low: jaggery 4 kg. 2 orders waiting. Pongal is in 36 days. Last year you sold 3× the jaggery. You have 4 kg.',
    );
    expect(s.words).toBe(countWords(s.text));
    expect(s.words).toBeLessThanOrEqual(BRIEFING_MAX_WORDS);
  });

  it('speaks "3 times", shows "3×"', () => {
    const s = buildBriefingScript(base, 'en');
    expect(s.text).toContain('3×');
    expect(s.speech).toContain('you sold 3 times the jaggery');
    expect(s.speech).not.toContain('×');
    expect(toSpeech('2.5× more', 'en')).toBe('2.5 times more');
  });

  it('writes Tamil and Hindi in their own script, ending on the festival line', () => {
    const ta = buildBriefingScript(base, 'ta');
    expect(ta.text.endsWith('பொங்கல் வர இன்னும் 36 நாள். போன வருடம் வெல்லம் 3 மடங்கு விற்றது. இப்போது 4 கிலோ இருக்கு.')).toBe(true);
    expect(ta.text).toContain('நேற்று விற்பனை ₹30,646.75, 44 பில்.');
    expect(ta.speech).toBe(ta.text);
    const hi = buildBriefingScript(base, 'hi');
    expect(hi.text.endsWith('पोंगल 36 दिन में है. पिछले साल गुड़ 3 गुना बिका. अभी 4 किलो है.')).toBe(true);
    expect(hi.text).toContain('कल की बिक्री ₹30,646.75, 44 बिल.');
  });

  it('never exceeds BRIEFING_MAX_WORDS (70) words, however long the lists and names are', () => {
    const long = (i: number) => stock(`x-${i}`, `Tata Sampann Unpolished Organic Toor Dal Premium Pack ${i} kg`, i);
    const heavy: Briefing = {
      ...base,
      out_of_stock_count: 14,
      out_of_stock: Array.from({ length: 8 }, (_, i) => long(0 * i)),
      low_stock_count: 23,
      low_stock: Array.from({ length: 8 }, (_, i) => long(i + 1)),
      pending_orders: 7,
      festivals: [
        {
          ...base.festivals[0]!,
          items: [{ ...base.festivals[0]!.items[0]!, sku: 'x', name: 'Fortune Sunlite Refined Sunflower Oil Family Saver Pouch 1 L', is_loose: false, unit: 'pcs' }],
        },
      ],
    };
    for (const lang of LANGS) {
      for (const b of [base, heavy]) {
        const s = buildBriefingScript(b, lang);
        expect(s.words, `${lang}: ${s.text}`).toBeLessThanOrEqual(BRIEFING_MAX_WORDS);
        const tail = festivalLines(b, lang).join(' ');
        expect(tail.length).toBeGreaterThan(0);
        expect(s.text.endsWith(tail), `${lang}: ${s.text}`).toBe(true);
      }
    }
    // Lists shrink before anything else is dropped: the counts stay truthful.
    expect(buildBriefingScript(heavy, 'en').text).toMatch(/Out of stock: .*(and \d+ more|14 items)\./);
  });

  it('handles a quiet day and no festival', () => {
    const quiet: Briefing = {
      ...base,
      yesterday: { date: '2026-12-08', total_paise: 0, bill_count: 0 },
      out_of_stock_count: 0,
      out_of_stock: [],
      low_stock_count: 0,
      low_stock: [],
      pending_orders: 0,
      festivals: [],
    };
    expect(buildBriefingScript(quiet, 'en').text).toBe('Good morning. No bills yesterday.');
    expect(festivalLines(quiet, 'en')).toEqual([]);
    for (const lang of LANGS) expect(buildBriefingScript(quiet, lang).text.length).toBeGreaterThan(0);
  });

  it('phrases near dates, a festival with nothing to stock up on, and an empty shelf', () => {
    const f = base.festivals[0]!;
    const at = (days: number, items = f.items): Briefing => ({ ...base, festivals: [{ ...f, days_away: days, items }] });
    expect(festivalLines(at(0), 'en')[0]).toBe('Pongal is today.');
    expect(festivalLines(at(1), 'en')[0]).toBe('Pongal is tomorrow.');
    expect(festivalLines(at(5, []), 'en')).toEqual(['Pongal is in 5 days.', 'Stock looks fine for it.']);
    expect(festivalLines(at(5, [{ ...f.items[0]!, stock: 0 }]), 'en').at(-1)).toBe('You have none.');
    expect(festivalLines(at(5, [f.items[1]!]), 'en')).toEqual([
      'Pongal is in 5 days.',
      'Last year you sold 3× the Amul Ghee 1 L.',
      'You have 26 packs.',
    ]);
  });

  it('picks the nearest festival and rounds uplift to half steps', () => {
    const f = base.festivals[0]!;
    const two: Briefing = { ...base, festivals: [{ ...f, name: 'Later', days_away: 40 }, { ...f, days_away: 12 }] };
    expect(festivalLines(two, 'en')[0]).toBe('Pongal is in 12 days.');
    expect(upliftText(2.96)).toBe('3');
    expect(upliftText(2.43)).toBe('2.5');
    expect(upliftText(2.2)).toBe('2');
  });
});

describe('expiring line (round 4)', () => {
  const exp = (name: string, days: number) => ({
    shop_product_id: `sp-${name}`,
    sku: name,
    name,
    brand: null,
    unit: 'pcs' as const,
    is_loose: false,
    stock: 4,
    expires_on: '2026-12-10',
    days_left: days,
  });
  const withExp: Briefing = {
    ...base,
    expiring_count: 3,
    expiring: [exp('Aavin Milk 500 ml', 0), exp('Modern Sandwich Bread 400 g', 1), exp('Amul Butter 100 g', 3)],
  };

  it('lists the items with relative days, before the festival line, in all three languages', () => {
    const en = buildBriefingScript(withExp, 'en').text;
    expect(en).toContain('3 items expire this week: Aavin Milk today, Modern Sandwich Bread tomorrow, Amul Butter in 3 days.');
    expect(en.indexOf('expire this week')).toBeLessThan(en.indexOf('Pongal'));
    const ta = buildBriefingScript(withExp, 'ta').text;
    expect(ta).toContain('இந்த வாரம் 3 பொருள் காலாவதி: Aavin Milk இன்று, Modern Sandwich Bread நாளை');
    expect(ta.indexOf('காலாவதி')).toBeLessThan(ta.indexOf('பொங்கல்'));
    const hi = buildBriefingScript(withExp, 'hi').text;
    expect(hi).toContain('इस हफ़्ते 3 आइटम एक्सपायर होंगे: Aavin Milk आज, Modern Sandwich Bread कल');
    expect(hi.indexOf('एक्सपायर')).toBeLessThan(hi.indexOf('पोंगल'));
  });

  it('says "already expired" for past dates and is absent with nothing expiring', () => {
    expect(buildBriefingScript({ ...base, expiring_count: 1, expiring: [exp('Paneer 200 g', -1)] }, 'en').text).toContain(
      '1 item expires this week: Paneer already expired.',
    );
    expect(buildBriefingScript(base, 'en').text).not.toContain('expire');
    expect(buildBriefingScript({ ...base, expiring: [], expiring_count: 0 }, 'ta').text).not.toContain('காலாவதி');
  });

  it('says how much is expiring when the database knows (0021), not the whole stock', () => {
    const b: Briefing = {
      ...base,
      expiring_count: 3,
      expiring: [
        { ...exp('Maggi 70 g', -1), stock: 15, expiry_qty: 3, expired_qty: 5 },
        { ...exp('Aavin Milk 500 ml', 0), stock: 20, expiry_qty: 18, expired_qty: 0 },
        { ...exp('Paneer', 1), stock: 4, unit: 'kg', is_loose: true, expiry_qty: 2.5, expired_qty: 0 },
      ],
    };
    expect(buildBriefingScript(b, 'en').text).toContain('3 items expire this week: Maggi: 5 already expired, Aavin Milk: 18 today, paneer: 2.5 kg tomorrow.'.replace('paneer', 'Paneer'));
    expect(buildBriefingScript(b, 'ta').text).toContain('Maggi: 5 ஏற்கனவே காலாவதி, Aavin Milk: இன்று 18, Paneer: நாளை 2.5 கிலோ');
    expect(buildBriefingScript(b, 'hi').text).toContain('Maggi: 5 एक्सपायर हो चुके, Aavin Milk: आज 18, Paneer: कल 2.5 किलो');
  });

  it('stays within 70 words with long lists, keeping the expiring count and the festival', () => {
    const many: Briefing = {
      ...withExp,
      out_of_stock_count: 30,
      out_of_stock: Array.from({ length: 8 }, (_, i) => stock(`o${i}`, `Some Very Long Product Name Number ${i} 500 g`, 0)),
      low_stock_count: 30,
      low_stock: Array.from({ length: 8 }, (_, i) => stock(`l${i}`, `Another Long Product Name Number ${i} 1 kg`, 2)),
      pending_orders: 9,
      expiring_count: 8,
      expiring: Array.from({ length: 8 }, (_, i) => exp(`Long Perishable Product ${i} 200 g`, i)),
    };
    for (const lang of ['en', 'ta', 'hi'] as Language[]) {
      const s = buildBriefingScript(many, lang);
      expect(s.words, `${lang}: ${s.text}`).toBeLessThanOrEqual(70);
      expect(s.text).toMatch(/8/);
    }
    expect(buildBriefingScript(many, 'en').text).toContain('items expire this week');
    expect(buildBriefingScript(many, 'en').text).toContain('Pongal');
  });
});
