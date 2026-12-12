// Fixture for the scan webcam-test replay (voice/__tests__/scan-followup.test.ts) and the matcher's
// sound tie-breaker tests: a small shop with several "milk" items and Britannia Milk Bikis, plus
// global aliases copied from the real seed (supabase/seed/aliases.ts) for these products.
import type { Alias, CatalogueItem, Unit } from '../../contracts/types.ts';

function item(key: string, name: string, brand: string, category: string, pack_size: number, unit: Unit, price_paise: number, stock = 20): CatalogueItem {
  return {
    shop_product_id: `sp-${key}`,
    product_id: `p-${key}`,
    name,
    brand,
    category,
    pack_size,
    unit,
    is_loose: false,
    price_paise,
    mrp_paise: price_paise,
    stock,
    reorder_level: 5,
  };
}

export function scanCatalogue(): CatalogueItem[] {
  return [
    item('bikis', 'Britannia Milk Bikis 100 g', 'Britannia', 'snacks', 100, 'g', 2500),
    item('goodday', 'Britannia Good Day Cashew 75 g', 'Britannia', 'snacks', 75, 'g', 3000),
    item('aavin', 'Aavin Milk 500 ml', 'Aavin', 'dairy', 500, 'ml', 2800),
    item('taaza', 'Amul Taaza Milk 500 ml', 'Amul', 'dairy', 500, 'ml', 2900),
    item('gold', 'Amul Gold Milk 500 ml', 'Amul', 'dairy', 500, 'ml', 3500),
    item('dairymilk', 'Cadbury Dairy Milk 50 g', 'Cadbury', 'snacks', 50, 'g', 6000),
    item('parle130', 'Parle-G Biscuits 130 g', 'Parle', 'snacks', 130, 'g', 1000),
    item('parle800', 'Parle-G Biscuits 800 g', 'Parle', 'snacks', 800, 'g', 9000),
  ];
}

/** The rest of the brands speech-to-text echoed back in the webcam test, one item each (name = brand). */
export const ECHO_BRANDS = [
  'Gold Winner', 'Idhayam', 'Aashirvaad', 'Sundrop', 'Daawat', 'MTR', 'India Gate', 'Tata Sampann', 'Madhur', 'Aachi', 'KLF Coconad', 'MDH',
  'Everest', 'Dalda', 'Sunfeast', 'Bingo', 'Lays', 'Kurkure', "Haldiram's", 'Vim', 'Colgate', 'Bisleri', 'Maaza', 'Comfort', 'Bru', 'Pepsodent',
  'Ghadi', 'Cinthol',
] as const;

export function echoBrandItems(): CatalogueItem[] {
  return ECHO_BRANDS.map((b, k) => item(`brand${k}`, `${b} 200 g`, b, 'misc', 200, 'g', 5000));
}

let aliasSeq = 0;
function alias(phrase: string, key: string): Alias {
  return { id: `alias-scan-${++aliasSeq}`, phrase, product_id: `p-${key}`, shop_id: null, language: 'en' };
}

/** Global aliases as in the seed: "milk" / "milk packet" are Aavin Milk 500 ml, "britannia" is Good Day. */
export function scanAliases(): Alias[] {
  return [
    alias('milk', 'aavin'), alias('milk packet', 'aavin'), alias('aavin milk', 'aavin'), alias('paal', 'aavin'),
    alias('milk bikis', 'bikis'), alias('milk biscuit', 'bikis'),
    alias('good day', 'goodday'), alias('britannia', 'goodday'), alias('britannia biscuit', 'goodday'),
    alias('dairy milk', 'dairymilk'),
    alias('parle', 'parle130'), alias('parle g', 'parle130'), alias('biscuit', 'parle130'),
  ];
}

/** New-item reply fix, case 2: the live shop's owner-created item "britannia 50 50" (pack 100 g, no
 *  brand set). `name` lets a test use either spelling ("britannia 50 50" / "Britannia 50-50"). */
export function ownBritannia5050(name = 'britannia 50 50'): CatalogueItem {
  return { ...item('own5050', name, 'Britannia', 'snacks', 100, 'g', 1000), brand: null };
}
