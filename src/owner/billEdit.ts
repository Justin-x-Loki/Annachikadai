// Pure draft for editing a closed bill on the Bills tab (edit_bill, migration 0022).
// Quantities are kept as the typed text so a half-typed "1." or an empty box survives re-renders.
import type { CatalogueItem, Unit } from '@shared/contracts/types.ts';

import type { DayBill } from '@/lib/billDay';
import { lineUnit } from '@/lib/lineQty';

export type EditPayMode = 'cash' | 'upi' | 'credit' | 'unpaid';

export interface DraftLine {
  shop_product_id: string;
  name: string;
  unit: Unit;
  /** Old lines keep the rate they were sold at; a new item shows today's price (the server agrees). */
  rate_paise: number;
  qtyText: string;
}

export interface BillDraft {
  lines: DraftLine[];
  mode: EditPayMode;
}

function fmt(q: number): string {
  return String(Math.round(q * 1000) / 1000);
}

/** Step for the − / + buttons: one pack, a quarter kg / litre, 50 g / ml. */
export function qtyStep(unit: Unit): number {
  if (unit === 'kg' || unit === 'l') return 0.25;
  if (unit === 'g' || unit === 'ml') return 50;
  return 1;
}

/** The typed quantity, or NaN when it is not a number above zero. */
export function draftQty(line: DraftLine): number {
  const t = line.qtyText.trim();
  if (!/^\d*\.?\d+$|^\d+\.$/.test(t)) return Number.NaN;
  const q = Math.round(Number(t) * 1000) / 1000;
  return q > 0 ? q : Number.NaN;
}

export function draftFromBill(bill: DayBill): BillDraft {
  const lines: DraftLine[] = [];
  for (const it of bill.items) {
    const have = lines.find((l) => l.shop_product_id === it.shop_product_id);
    if (have) {
      have.qtyText = fmt(Number(have.qtyText) + it.qty);
      continue;
    }
    lines.push({
      shop_product_id: it.shop_product_id,
      name: it.name,
      unit: it.unit as Unit,
      rate_paise: it.rate_paise,
      qtyText: fmt(it.qty),
    });
  }
  const m = bill.payment_mode;
  return { lines, mode: m === 'cash' || m === 'upi' || m === 'credit' ? m : 'unpaid' };
}

export function lineAmount(line: DraftLine): number {
  const q = draftQty(line);
  return Number.isNaN(q) ? 0 : Math.round(q * line.rate_paise);
}

export function draftTotal(draft: BillDraft): number {
  return draft.lines.reduce((s, l) => s + lineAmount(l), 0);
}

/** Every line has a quantity above zero and there is at least one line. */
export function draftValid(draft: BillDraft): boolean {
  return draft.lines.length > 0 && draft.lines.every((l) => !Number.isNaN(draftQty(l)));
}

export function setLineQty(draft: BillDraft, id: string, qtyText: string): BillDraft {
  return {
    ...draft,
    lines: draft.lines.map((l) => (l.shop_product_id === id ? { ...l, qtyText } : l)),
  };
}

/** − / +: moves by one step, never below one step (use remove to drop a line). */
export function bumpLine(draft: BillDraft, id: string, dir: 1 | -1): BillDraft {
  return {
    ...draft,
    lines: draft.lines.map((l) => {
      if (l.shop_product_id !== id) return l;
      const step = qtyStep(l.unit);
      const q = draftQty(l);
      const base = Number.isNaN(q) ? 0 : q;
      return { ...l, qtyText: fmt(Math.max(step, base + dir * step)) };
    }),
  };
}

export function removeLine(draft: BillDraft, id: string): BillDraft {
  return { ...draft, lines: draft.lines.filter((l) => l.shop_product_id !== id) };
}

/** Adds an item from the catalogue: one more step when it is already on the bill. */
export function addCatalogueItem(draft: BillDraft, item: CatalogueItem): BillDraft {
  if (draft.lines.some((l) => l.shop_product_id === item.shop_product_id)) {
    return bumpLine(draft, item.shop_product_id, 1);
  }
  const unit = lineUnit(item);
  return {
    ...draft,
    lines: [
      ...draft.lines,
      {
        shop_product_id: item.shop_product_id,
        name: item.name,
        unit,
        rate_paise: item.price_paise,
        qtyText: unit === 'g' || unit === 'ml' ? '100' : '1',
      },
    ],
  };
}

export function draftToRpc(draft: BillDraft): {
  p_lines: { shop_product_id: string; qty: number }[];
  p_payment_mode: 'cash' | 'upi' | 'credit' | null;
} {
  return {
    p_lines: draft.lines.map((l) => ({ shop_product_id: l.shop_product_id, qty: draftQty(l) })),
    p_payment_mode: draft.mode === 'unpaid' ? null : draft.mode,
  };
}

/** True when saving would change something. */
export function draftChanged(bill: DayBill, draft: BillDraft): boolean {
  const orig = draftFromBill(bill);
  if (orig.mode !== draft.mode || orig.lines.length !== draft.lines.length) return true;
  return draft.lines.some((l, i) => {
    const o = orig.lines[i]!;
    return o.shop_product_id !== l.shop_product_id || draftQty(o) !== draftQty(l);
  });
}
