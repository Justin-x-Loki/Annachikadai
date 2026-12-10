import { describe, expect, it } from 'vitest';

import { draftToInput, EMPTY_DRAFT, packText, parsePack } from '../productDraft.ts';

describe('product draft', () => {
  it('reads pack sizes', () => {
    expect(parsePack('200 g')).toEqual({ size: 200, unit: 'g' });
    expect(parsePack('1L')).toEqual({ size: 1, unit: 'l' });
    expect(parsePack('1,5 kg')).toEqual({ size: 1.5, unit: 'kg' });
    expect(parsePack('6')).toEqual({ size: 6, unit: 'pcs' });
    expect(parsePack('500 gms')).toEqual({ size: 500, unit: 'g' });
    expect(parsePack('two kg')).toBeNull();
    expect(parsePack('0 g')).toBeNull();
    expect(parsePack('5 boxes')).toBeNull();
    expect(packText(500, 'g')).toBe('500 g');
    expect(packText(1, 'l')).toBe('1 L');
  });

  it('turns a pack draft into create_product arguments', () => {
    const r = draftToInput({
      ...EMPTY_DRAFT, name: '  Aavin  Paneer ', brand: 'Aavin', pack: '200 g', rate: '90', mrp: '95', qty: '10', expiry: '2026-12-20',
    });
    expect(r).toEqual({
      ok: true,
      input: {
        name: 'Aavin Paneer', brand: 'Aavin', category: null, pack_size: 200, unit: 'g', is_loose: false,
        mrp_paise: 9500, price_paise: 9000, qty: 10, expiry: '2026-12-20',
      },
    });
  });

  it('handles loose goods and an empty MRP / qty', () => {
    const r = draftToInput({ ...EMPTY_DRAFT, name: 'Ragi', is_loose: true, unit: 'kg', pack: 'ignored', rate: '₹60', qty: '' });
    expect(r.ok && r.input).toMatchObject({ pack_size: null, unit: 'kg', mrp_paise: null, price_paise: 6000, qty: 0 });
  });

  it('names the first bad field', () => {
    expect(draftToInput(EMPTY_DRAFT)).toMatchObject({ ok: false, field: 'name' });
    expect(draftToInput({ ...EMPTY_DRAFT, name: 'X', pack: 'big' })).toMatchObject({ field: 'pack' });
    expect(draftToInput({ ...EMPTY_DRAFT, name: 'X', pack: '1 kg', rate: '0.5' })).toMatchObject({ field: 'rate' });
    expect(draftToInput({ ...EMPTY_DRAFT, name: 'X', pack: '1 kg', rate: '5', mrp: 'abc' })).toMatchObject({ field: 'mrp' });
    expect(draftToInput({ ...EMPTY_DRAFT, name: 'X', pack: '1 kg', rate: '5', qty: '1.5' })).toMatchObject({ field: 'qty' });
    expect(draftToInput({ ...EMPTY_DRAFT, name: 'X', pack: '1 kg', rate: '5', expiry: '31/02/2027' })).toMatchObject({ field: 'expiry' });
  });
});
