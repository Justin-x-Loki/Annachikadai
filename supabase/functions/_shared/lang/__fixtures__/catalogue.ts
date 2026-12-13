// In-folder fixture catalogue + aliases for the language-core tests (independent of the real seed).
import type { Alias, CatalogueItem, Language, Unit } from '../../contracts/types.ts';

export const FIXTURE_SHOP_ID = 'shop-1';

function item(
  key: string,
  name: string,
  brand: string | null,
  category: string,
  pack_size: number | null,
  unit: Unit,
  is_loose: boolean,
  price_paise: number,
  stock: number,
): CatalogueItem {
  return {
    shop_product_id: `sp-${key}`,
    product_id: `p-${key}`,
    name,
    brand,
    category,
    pack_size,
    unit,
    is_loose,
    price_paise,
    mrp_paise: Math.round(price_paise * 1.08),
    stock,
    reorder_level: 5,
  };
}

export function makeCatalogue(): CatalogueItem[] {
  return [
    item('sugar', 'Sugar (loose)', null, 'Sugar', null, 'kg', true, 4400, 40),
    item('toor', 'Toor Dal (loose)', null, 'Dal', null, 'kg', true, 16500, 25),
    item('moong', 'Moong Dal (loose)', null, 'Dal', null, 'kg', true, 14000, 12),
    item('ponni', 'Ponni Rice (loose)', null, 'Rice', null, 'kg', true, 5800, 80),
    item('onion', 'Onion (loose)', null, 'Vegetables', null, 'kg', true, 3500, 30),
    item('turmeric', 'Turmeric Powder (loose)', null, 'Spices', null, 'kg', true, 22000, 5),
    item('chilli', 'Red Chilli Powder (loose)', null, 'Spices', null, 'kg', true, 38000, 0),
    item('salt', 'Tata Salt 1 kg', 'Tata', 'Salt', 1, 'kg', false, 2800, 30),
    item('atta', 'Aashirvaad Atta 5 kg', 'Aashirvaad', 'Atta', 5, 'kg', false, 27500, 10),
    item('fortune1', 'Fortune Sunflower Oil 1 L', 'Fortune', 'Edible Oil', 1, 'l', false, 14500, 20),
    item('fortune5', 'Fortune Sunflower Oil 5 L', 'Fortune', 'Edible Oil', 5, 'l', false, 70000, 6),
    item('goldwinner', 'Gold Winner Sunflower Oil 1 L', 'Gold Winner', 'Edible Oil', 1, 'l', false, 15000, 8),
    item('idhayam', 'Idhayam Sesame Oil 500 ml', 'Idhayam', 'Edible Oil', 500, 'ml', false, 21000, 7),
    item('surf100', 'Surf Excel 100 g', 'Surf Excel', 'Detergent', 100, 'g', false, 2000, 0),
    item('surf500', 'Surf Excel 500 g', 'Surf Excel', 'Detergent', 500, 'g', false, 11000, 12),
    item('surf1000', 'Surf Excel 1 kg', 'Surf Excel', 'Detergent', 1, 'kg', false, 21000, 6),
    item('rin', 'Rin Detergent Bar 250 g', 'Rin', 'Detergent', 250, 'g', false, 2500, 15),
    item('parle55', 'Parle-G 55 g', 'Parle', 'Biscuits', 55, 'g', false, 500, 50),
    item('parle800', 'Parle-G 800 g', 'Parle', 'Biscuits', 800, 'g', false, 8000, 4),
    item('goodday', 'Britannia Good Day 100 g', 'Britannia', 'Biscuits', 100, 'g', false, 3000, 14),
    item('maggi', 'Maggi Noodles 70 g', 'Maggi', 'Noodles', 70, 'g', false, 1400, 60),
    item('amulmilk', 'Amul Taaza Milk 500 ml', 'Amul', 'Milk', 500, 'ml', false, 3100, 18),
    item('aavin', 'Aavin Milk 500 ml', 'Aavin', 'Milk', 500, 'ml', false, 2600, 22),
    item('amulbutter', 'Amul Butter 100 g', 'Amul', 'Dairy', 100, 'g', false, 5800, 9),
    item('tea', 'Tata Tea Gold 250 g', 'Tata', 'Tea', 250, 'g', false, 15000, 11),
    item('coffee', 'Bru Instant Coffee 50 g', 'Bru', 'Coffee', 50, 'g', false, 18000, 6),
    item('colgate', 'Colgate Strong Teeth 100 g', 'Colgate', 'Toothpaste', 100, 'g', false, 5500, 16),
    item('lifebuoy', 'Lifebuoy Soap 100 g', 'Lifebuoy', 'Soap', 100, 'g', false, 3400, 25),
    item('bread', 'Modern Bread 400 g', 'Modern', 'Bread', 400, 'g', false, 4500, 0),
    item('eggs', 'Eggs', null, 'Eggs', null, 'pcs', false, 700, 120),
    item('vim', 'Vim Dishwash Bar 200 g', 'Vim', 'Detergent', 200, 'g', false, 1800, 20),
    item('ghee', 'Aavin Ghee 500 ml', 'Aavin', 'Dairy', 500, 'ml', false, 32000, 5),
    item('pepsi', 'Pepsi 750 ml', 'Pepsi', 'Cold Drinks', 750, 'ml', false, 4000, 10),
    item('rice5', 'Sona Masoori Rice 5 kg', 'Sona', 'Rice', 5, 'kg', false, 36000, 3),
    item('tomato', 'Tomato (loose)', null, 'Vegetables', null, 'kg', true, 3000, 20),
    item('potato', 'Potato (loose)', null, 'Vegetables', null, 'kg', true, 3200, 35),
  ];
}

let n = 0;
function alias(phrase: string, language: Language, keys: string[], shop: string | null = null): Alias[] {
  return keys.map((k) => ({ id: `a-${++n}`, phrase, language, product_id: `p-${k}`, shop_id: shop }));
}

const OILS = ['fortune1', 'fortune5', 'goldwinner', 'idhayam'];

export function makeAliases(): Alias[] {
  n = 0;
  return [
    ...alias('sugar', 'en', ['sugar']),
    ...alias('sakkarai', 'ta', ['sugar']),
    ...alias('sarkarai', 'ta', ['sugar']),
    ...alias('cheeni', 'hi', ['sugar']),
    ...alias('chini', 'hi', ['sugar']),
    ...alias('tel', 'hi', OILS),
    ...alias('ennai', 'ta', OILS),
    ...alias('fortune', 'en', ['fortune1', 'fortune5']),
    ...alias('fortune tel', 'en', ['fortune1', 'fortune5']),
    ...alias('fortune ennai', 'ta', ['fortune1', 'fortune5']),
    ...alias('gold winner tel', 'en', ['goldwinner']),
    ...alias('nallennai', 'ta', ['idhayam']),
    ...alias('surf', 'en', ['surf500', 'surf1000']),
    ...alias('surf excel', 'en', ['surf500', 'surf1000']),
    ...alias('laal parle', 'hi', ['parle55']),
    ...alias('parle', 'en', ['parle55', 'parle800']),
    ...alias('parle g', 'en', ['parle55', 'parle800']),
    ...alias('maggi', 'en', ['maggi']),
    ...alias('doodh', 'hi', ['amulmilk', 'aavin']),
    ...alias('paal', 'ta', ['amulmilk', 'aavin']),
    ...alias('milk', 'en', ['amulmilk', 'aavin']),
    ...alias('dal', 'hi', ['toor']),
    ...alias('paruppu', 'ta', ['toor']),
    ...alias('toor dal', 'en', ['toor']),
    ...alias('moong dal', 'en', ['moong']),
    ...alias('namak', 'hi', ['salt']),
    ...alias('uppu', 'ta', ['salt']),
    ...alias('salt', 'en', ['salt']),
    ...alias('atta', 'hi', ['atta']),
    ...alias('aata', 'hi', ['atta']),
    ...alias('chawal', 'hi', ['ponni', 'rice5']),
    ...alias('arisi', 'ta', ['ponni']),
    ...alias('rice', 'en', ['ponni', 'rice5']),
    ...alias('pyaz', 'hi', ['onion']),
    ...alias('vengayam', 'ta', ['onion']),
    ...alias('mutta', 'ta', ['eggs']),
    ...alias('anda', 'hi', ['eggs']),
    ...alias('chai patti', 'hi', ['tea']),
    ...alias('manjal', 'ta', ['turmeric']),
    ...alias('rin', 'en', ['rin']),
    // round 4 (as in the real seed: 'aavin paal' is the Aavin pack)
    ...alias('aavin paal', 'ta', ['aavin']),
    ...alias('bread', 'en', ['bread']),
    // shop-specific
    ...alias('annachi tel', 'ta', ['goldwinner'], FIXTURE_SHOP_ID),
    ...alias('thanga ponni', 'ta', ['ponni'], FIXTURE_SHOP_ID),
  ];
}
