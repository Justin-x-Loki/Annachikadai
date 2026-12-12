// A new item being added (Add item form, ProductConfirmCard): pure parsing and validation, so the
// form, the camera flow and the voice track's add_product intent all check the same rules as
// create_product (0017) before calling the server.
import type { Unit } from '@shared/contracts/types.ts';

import type { NewProductInput } from '@/lib/db.ts';
import type { MsgKey } from '@/lib/i18n.ts';

import { isIsoDay } from './expiry.ts';

export interface ProductDraft {
  name: string;
  brand: string;
  /** Pack goods: "200 g", "1 L", "6 pcs". Loose goods: "" (sold per `unit`). */
  pack: string;
  is_loose: boolean;
  /** Loose goods: kg or l. Pack goods: taken from `pack`. */
  unit: Unit;
  /** Rupees as typed. */
  rate: string;
  /** Rupees as typed; empty = same as the rate. */
  mrp: string;
  /** Packs, or kg / l for loose goods, as typed. */
  qty: string;
  /** YYYY-MM-DD or empty. */
  expiry: string;
  category?: string;
}

export const EMPTY_DRAFT: ProductDraft = {
  name: '',
  brand: '',
  pack: '',
  is_loose: false,
  unit: 'pcs',
  rate: '',
  mrp: '',
  qty: '',
  expiry: '',
};

const UNIT_WORDS: Record<string, Unit> = {
  g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g',
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg',
  ml: 'ml',
  l: 'l', lt: 'l', ltr: 'l', litre: 'l', liter: 'l', litres: 'l',
  pc: 'pcs', pcs: 'pcs', piece: 'pcs', pieces: 'pcs', pkt: 'pcs', nos: 'pcs',
};

/** "200 g" / "1L" / "1.5 kg" / "6 pcs" -> { size, unit }; null when it cannot be read. */
export function parsePack(text: string): { size: number; unit: Unit } | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)?\s*$/.exec(text);
  if (!m) return null;
  const size = Number(m[1]!.replace(',', '.'));
  const unit = m[2] ? UNIT_WORDS[m[2].toLowerCase()] : 'pcs';
  if (!unit || !(size > 0) || size > 100000) return null;
  return { size, unit };
}

/** { size: 200, unit: 'g' } -> "200 g". */
export function packText(size: number | null | undefined, unit: Unit): string {
  if (!size) return '';
  return `${Math.round(size * 1000) / 1000} ${unit === 'l' ? 'L' : unit}`;
}

function rupeesToPaise(text: string): number | null {
  const t = text.trim().replace(/[₹,\s]/g, '');
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) ? Math.round(v * 100) : NaN;
}

export type DraftCheck = { ok: true; input: NewProductInput } | { ok: false; error: MsgKey; field: keyof ProductDraft };

/** Validates a draft and turns it into create_product's arguments. */
export function draftToInput(d: ProductDraft): DraftCheck {
  const name = d.name.trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, error: 'add.needName', field: 'name' };
  let pack_size: number | null = null;
  let unit: Unit = d.unit;
  if (d.is_loose) {
    unit = d.unit === 'l' ? 'l' : 'kg';
  } else {
    const p = parsePack(d.pack);
    if (!p) return { ok: false, error: 'add.needPack', field: 'pack' };
    // "100" with no unit is never saved as 100 pcs (the production 50-50 was meant as 100 g): the
    // owner adds the unit. The voice card's own default "1 pcs" has its unit.
    if (!/[a-z]/i.test(d.pack)) return { ok: false, error: 'add.needPackUnit', field: 'pack' };
    pack_size = p.size;
    unit = p.unit;
  }
  const price = rupeesToPaise(d.rate);
  if (price === null || Number.isNaN(price) || price < 100 || price > 10_000_000) {
    return { ok: false, error: 'add.needRate', field: 'rate' };
  }
  const mrp = rupeesToPaise(d.mrp);
  if (Number.isNaN(mrp) || (mrp !== null && (mrp < 0 || mrp > 10_000_000))) {
    return { ok: false, error: 'add.badMrp', field: 'mrp' };
  }
  const qtyText = d.qty.trim().replace(',', '.');
  const qty = qtyText === '' ? 0 : Number(qtyText);
  if (!Number.isFinite(qty) || qty < 0 || qty > 100000 || (!d.is_loose && !Number.isInteger(qty))) {
    return { ok: false, error: 'add.badQty', field: 'qty' };
  }
  const expiry = d.expiry.trim();
  if (expiry && !isIsoDay(expiry)) return { ok: false, error: 'stock.badDate', field: 'expiry' };
  return {
    ok: true,
    input: {
      name,
      brand: d.brand.trim() || null,
      category: d.category?.trim() || null,
      pack_size,
      unit,
      is_loose: d.is_loose,
      mrp_paise: mrp,
      price_paise: price,
      qty: Math.round(qty * 1000) / 1000,
      expiry: expiry || null,
    },
  };
}
