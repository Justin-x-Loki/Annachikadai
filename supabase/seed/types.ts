import type { Language, Unit } from '../functions/_shared/contracts/types.ts';

export interface SeedShop {
  id: string;
  name: string;
  area: string;
  upi_vpa: string;
  languages: Language[];
  is_test: false;
}

export interface SeedProduct {
  sku: string;
  name: string;
  brand: string | null;
  category: string;
  /** null for loose goods (priced per 1 kg / 1 l). */
  pack_size: number | null;
  unit: Unit;
  is_loose: boolean;
  mrp_paise: number;
}

export interface SeedShopProduct {
  shop_id: string;
  sku: string;
  price_paise: number;
  stock: number;
  reorder_level: number;
}

export interface SeedAlias {
  /** Lowercase, trimmed, single-spaced, no punctuation. */
  phrase: string;
  language: Language;
  sku: string;
}
