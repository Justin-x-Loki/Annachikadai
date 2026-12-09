import type { CatalogueItem } from '@shared/contracts/types.ts';
import { describe, expect, it } from 'vitest';

import { lineQty, lineUnit, unitLabel } from '../lineQty';

const item = (over: Partial<CatalogueItem>): CatalogueItem => ({
  shop_product_id: 'sp',
  product_id: 'p',
  name: 'x',
  brand: null,
  category: 'c',
  pack_size: null,
  unit: 'kg',
  is_loose: false,
  price_paise: 100,
  mrp_paise: 100,
  stock: 10,
  reorder_level: 2,
  ...over,
});

describe('lineQty / lineUnit', () => {
  const surf500 = item({ unit: 'g', pack_size: 500 });
  const sugarLoose = item({ unit: 'kg', is_loose: true });
  const oil1l = item({ unit: 'l', pack_size: 1 });
  const sugar1kgPack = item({ unit: 'kg', pack_size: 1 });

  it('counts pack goods in pcs', () => {
    expect(lineUnit(surf500)).toBe('pcs');
    expect(lineQty({ qty: 1, unit: 'pcs' }, surf500)).toBe(1);
    expect(lineQty({ qty: 3, unit: 'pcs' }, surf500)).toBe(3);
  });

  it('turns a spoken amount of a pack good into packs, never 500 packs', () => {
    expect(lineQty({ qty: 500, unit: 'g' }, surf500)).toBe(1);
    expect(lineQty({ qty: 1, unit: 'kg' }, surf500)).toBe(2);
    expect(lineQty({ qty: 1, unit: 'l' }, oil1l)).toBe(1);
    expect(lineQty({ qty: 2, unit: 'kg' }, sugar1kgPack)).toBe(2);
    expect(lineQty({ qty: 100, unit: 'g' }, surf500)).toBe(1);
  });

  it('keeps loose goods in their unit, converting grams', () => {
    expect(lineUnit(sugarLoose)).toBe('kg');
    expect(lineQty({ qty: 2, unit: 'kg' }, sugarLoose)).toBe(2);
    expect(lineQty({ qty: 500, unit: 'g' }, sugarLoose)).toBe(0.5);
  });
});

describe('unitLabel', () => {
  it('never shows "pcs": packs with a size are "pkt", other counted goods "pc"', () => {
    expect(unitLabel('pcs', 'Surf Excel 500 g')).toBe('pkt');
    expect(unitLabel('pcs', 'Fortune Sunflower Oil 1 L')).toBe('pkt');
    expect(unitLabel('pcs', 'Parle-G 130 g')).toBe('pkt');
    expect(unitLabel('pcs', 'Lifebuoy Soap')).toBe('pc');
    expect(unitLabel('pcs')).toBe('pc');
  });
  it('leaves weights and volumes alone', () => {
    expect(unitLabel('kg', 'Sugar (loose)')).toBe('kg');
    expect(unitLabel('l', 'Milk (loose)')).toBe('l');
  });
});
