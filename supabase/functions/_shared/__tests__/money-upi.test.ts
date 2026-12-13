import { describe, expect, it } from 'vitest';

import { IntentSchema } from '../contracts/intents.ts';
import { VoiceRequestSchema } from '../contracts/voice.ts';
import { formatINR, lineAmountPaise, rupeesToPaise, sumPaise } from '../money.ts';
import { expiredStock, freshStock, stockBand } from '../stock.ts';
import { buildUpiUri } from '../upi.ts';

describe('money', () => {
  it('converts and sums paise', () => {
    expect(rupeesToPaise(41.2)).toBe(4120);
    expect(lineAmountPaise(0.5, 4800)).toBe(2400);
    expect(lineAmountPaise(3, 999)).toBe(2997);
    expect(sumPaise([100, 250, 50])).toBe(400);
  });

  it('formats with Indian grouping', () => {
    expect(formatINR(41200)).toBe('₹412');
    expect(formatINR(41250)).toBe('₹412.50');
    expect(formatINR(12345678900)).toBe('₹12,34,56,789');
    expect(formatINR(-500, { symbol: false })).toBe('-5');
  });
});

describe('upi', () => {
  it('builds an exact-amount URI', () => {
    const uri = buildUpiUri({ vpa: 'murugan@okaxis', name: 'Murugan Stores', amountPaise: 41250, note: 'Bill 1' });
    expect(uri).toBe('upi://pay?pa=murugan%40okaxis&pn=Murugan%20Stores&am=412.50&cu=INR&tn=Bill%201');
  });

  it('rejects bad input', () => {
    expect(() => buildUpiUri({ vpa: 'nope', name: 'x', amountPaise: 100 })).toThrow();
    expect(() => buildUpiUri({ vpa: 'a@ok', name: 'x', amountPaise: 0 })).toThrow();
  });
});

describe('stock band', () => {
  it('never exposes counts, only bands', () => {
    expect(stockBand(0, 5)).toBe('out_of_stock');
    expect(stockBand(3, 5)).toBe('few_left');
    expect(stockBand(20, 5)).toBe('in_stock');
  });
});

describe('contracts', () => {
  it('parses intents and rejects bad ones', () => {
    expect(IntentSchema.parse({ type: 'switch_bill', bill_no: 2 })).toEqual({ type: 'switch_bill', bill_no: 2 });
    expect(() => IntentSchema.parse({ type: 'switch_bill', bill_no: 6 })).toThrow();
    expect(() => IntentSchema.parse({ type: 'mark_order_ready', order_code: 'K-47' })).toThrow();
  });

  it('requires exactly one of audio or text', () => {
    const base = { mode: 'owner', shop_id: 's1' } as const;
    expect(VoiceRequestSchema.safeParse({ ...base, text: 'Bill 1' }).success).toBe(true);
    expect(VoiceRequestSchema.safeParse(base).success).toBe(false);
    expect(VoiceRequestSchema.safeParse({ ...base, text: 'a', audio_base64: 'b' }).success).toBe(false);
  });
});

describe('stock past its date (live fix 6)', () => {
  const today = '2026-12-12';
  it('expired quantity is not stock that can be sold', () => {
    expect(freshStock({ stock: 37, expires_on: '2026-12-10', expiry_qty: 37 }, today)).toBe(0);
    expect(freshStock({ stock: 37, expires_on: '2026-12-10', expiry_qty: null }, today)).toBe(0); // no quantities: all of it
    expect(freshStock({ stock: 15, expires_on: '2026-12-10', expiry_qty: 5, next_expires_on: '2027-03-12' }, today)).toBe(10);
    expect(freshStock({ stock: 2.5, expires_on: '2026-12-10', expiry_qty: 0.4 }, today)).toBe(2.1);
  });
  it('good on its last day, later, and when no date is tracked', () => {
    for (const expires_on of ['2026-12-12', '2027-01-01', null, undefined]) expect(freshStock({ stock: 37, expires_on, expiry_qty: 37 }, today)).toBe(37);
    expect(expiredStock({ stock: 0, expires_on: '2026-12-10', expiry_qty: 5 }, today)).toBe(0);
  });
});
