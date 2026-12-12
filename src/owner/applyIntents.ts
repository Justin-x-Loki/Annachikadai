// Pure reducer for the owner counter (PRD OB-3/OB-9). No I/O, no React; deterministic given `newId`
// (and the wall clock for `opened_at`). Implemented by task 2B.
import { LOW_CONFIDENCE, type Intent, type IntentItem, type IntentOf } from '@shared/contracts/intents.ts';
import {
  MAX_OPEN_BILLS,
  type BillLine,
  type BillNo,
  type CatalogueItem,
  type OpenBill,
  type Uuid,
} from '@shared/contracts/types.ts';
import { lineAmountPaise } from '@shared/money.ts';

import { lineQty, lineUnit } from '@/lib/lineQty';
import { t } from '@/lib/i18n.ts';

export interface BillsState {
  bills: Partial<Record<BillNo, OpenBill>>;
  /** Sticky bill context (PRD OB-3). */
  active: BillNo | null;
}

export interface ApplyResult {
  state: BillsState;
  /** Clarifications to show as choice chips; never blocks the sale (PRD OB-9). */
  clarifications: IntentOf<'ask_clarification'>[];
  /** Set when a close_bill intent asked to close this bill; the screen opens CloseBillSheet. */
  closeRequested: BillNo | null;
  /** Order codes the owner marked ready by voice; the screen calls rpc mark_order_ready. */
  ordersReady: string[];
}

export type CatalogueIndex = ReadonlyMap<Uuid, CatalogueItem>;

export const EMPTY_BILLS: BillsState = { bills: {}, active: null };

export const BILL_NOS: readonly BillNo[] = [1, 2, 3, 4, 5];

export function isBillNo(n: unknown): n is BillNo {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_OPEN_BILLS;
}

export function openBillNos(state: BillsState): BillNo[] {
  return BILL_NOS.filter((n) => state.bills[n] !== undefined);
}

/** A bill that was named (voice "Bill 3", tapped badge) but never got a line. It counts as free. */
export function isEmptyBill(bill: OpenBill | undefined): boolean {
  return bill !== undefined && bill.lines.length === 0;
}

/** Lowest bill number that is unused or empty (an empty bill is reused, audit 3.3). */
export function lowestFreeBillNo(state: BillsState): BillNo | null {
  return BILL_NOS.find((n) => state.bills[n] === undefined || isEmptyBill(state.bills[n])) ?? null;
}

/** The open bill a customer order is already loaded on, if any. */
export function billForOrder(state: BillsState, orderId: Uuid): BillNo | null {
  return BILL_NOS.find((n) => state.bills[n]?.order_id === orderId) ?? null;
}

/** When every slot is taken: the bill to close first (the one open the longest). */
export function billToCloseFirst(state: BillsState): BillNo | null {
  const open = openBillNos(state).filter((n) => !isEmptyBill(state.bills[n]));
  if (open.length === 0) return null;
  return open.reduce((a, b) => (state.bills[b]!.opened_at < state.bills[a]!.opened_at ? b : a));
}

export function noFreeBillMessage(state: BillsState): string {
  const n = billToCloseFirst(state);
  return n === null
    ? t('bills.allInUse')
    : t('bills.allInUseClose', { n });
}

export function billTotalPaise(bill: OpenBill | undefined): number {
  return bill ? bill.lines.reduce((sum, l) => sum + l.amount_paise, 0) : 0;
}

export function newBill(billNo: BillNo, newId: () => string, orderId: Uuid | null = null): OpenBill {
  return {
    bill_no: billNo,
    client_bill_id: newId(),
    lines: [],
    order_id: orderId,
    opened_at: new Date().toISOString(),
  };
}

function withQty(line: BillLine, qty: number): BillLine {
  return { ...line, qty, amount_paise: lineAmountPaise(qty, line.rate_paise) };
}

/** Builds a confident bill line from a catalogue item, using the shop's price. */
export function makeLine(item: CatalogueItem, qty: number, newId: () => string): BillLine {
  return {
    line_id: newId(),
    shop_product_id: item.shop_product_id,
    name: item.name,
    qty,
    unit: lineUnit(item),
    rate_paise: item.price_paise,
    amount_paise: lineAmountPaise(qty, item.price_paise),
    confidence: 1,
    uncertain: false,
  };
}

function lineFromIntent(
  it: IntentItem,
  cat: CatalogueItem,
  alternatives: IntentOf<'add_items'>['alternatives'],
  newId: () => string,
): BillLine {
  const qty = lineQty(it, cat);
  const uncertain = it.confidence < LOW_CONFIDENCE;
  const choices = alternatives?.[it.shop_product_id];
  return {
    ...makeLine(cat, qty, newId),
    spoken: it.spoken,
    confidence: it.confidence,
    uncertain,
    ...(uncertain && choices && choices.length > 0 ? { choices: choices.map((c) => ({ ...c })) } : {}),
  };
}

/**
 * Items a reply names that this app's catalogue does not have (added on another device, or the list
 * did not load). `acts`: the reply would change something for them (bill line, receipt, rate), so it
 * must not be reported as done. The rest (stock questions, choice chips) only need the fresh list.
 */
export function missingItems(intents: readonly Intent[], catalogue: CatalogueIndex, state: BillsState): { acts: Uuid[]; asks: Uuid[] } {
  const acts = new Set<Uuid>();
  const asks = new Set<Uuid>();
  for (const i of intents) {
    if (i.type === 'add_items' || i.type === 'receive_stock') i.items.forEach((x) => acts.add(x.shop_product_id));
    else if (i.type === 'set_price' && i.shop_product_id) acts.add(i.shop_product_id);
    else if (i.type === 'set_qty') {
      // A line that is already on a bill needs no catalogue row.
      const onBill = Object.values(state.bills).some((b) => b?.lines.some((l) => l.shop_product_id === i.shop_product_id));
      if (!onBill) acts.add(i.shop_product_id);
    } else if (i.type === 'query_stock') [...i.shop_product_ids, ...(i.shop_product_id ? [i.shop_product_id] : [])].forEach((id) => asks.add(id));
    else if (i.type === 'ask_clarification') i.options.forEach((o) => asks.add(o.shop_product_id));
  }
  const gone = (ids: Set<Uuid>) => [...ids].filter((id) => !catalogue.has(id));
  return { acts: gone(acts), asks: gone(asks) };
}

export function applyIntents(
  state: BillsState,
  intents: readonly Intent[],
  catalogue: CatalogueIndex,
  newId: () => string,
): ApplyResult {
  let bills: Partial<Record<BillNo, OpenBill>> = { ...state.bills };
  let active: BillNo | null = state.active;
  const clarifications: IntentOf<'ask_clarification'>[] = [];
  const ordersReady: string[] = [];
  let closeRequested: BillNo | null = null;

  const ensureBill = (n: BillNo): OpenBill => {
    const existing = bills[n];
    if (existing) return existing;
    const created = newBill(n, newId);
    bills = { ...bills, [n]: created };
    return created;
  };
  const putLines = (n: BillNo, lines: BillLine[]) => {
    const b = ensureBill(n);
    bills = { ...bills, [n]: { ...b, lines } };
  };
  /** Explicit bill_no, else the sticky active bill, else Bill 1 (or the lowest open/free one). */
  const targetBill = (explicit: number | undefined): BillNo => {
    if (explicit !== undefined && isBillNo(explicit)) return explicit;
    if (active !== null) return active;
    return lowestFreeBillNo({ bills, active }) ?? openBillNos({ bills, active })[0] ?? 1;
  };

  for (const intent of intents) {
    switch (intent.type) {
      case 'switch_bill': {
        if (!isBillNo(intent.bill_no)) break;
        ensureBill(intent.bill_no);
        active = intent.bill_no;
        break;
      }
      case 'add_items': {
        const valid = intent.items.filter((it) => catalogue.has(it.shop_product_id));
        if (valid.length === 0) break;
        const n = targetBill(intent.bill_no);
        let lines = ensureBill(n).lines;
        active = n;
        for (const it of valid) {
          const cat = catalogue.get(it.shop_product_id)!;
          const incoming = lineFromIntent(it, cat, intent.alternatives, newId);
          const at = lines.findIndex((l) => l.shop_product_id === it.shop_product_id);
          if (at >= 0) {
            const old = lines[at]!;
            const merged = withQty(old, old.qty + incoming.qty);
            // Still doubtful only if both mentions were doubtful.
            merged.uncertain = old.uncertain && incoming.uncertain;
            if (!merged.uncertain) delete merged.choices;
            lines = lines.map((l, i) => (i === at ? merged : l));
          } else {
            lines = [...lines, incoming];
          }
        }
        putLines(n, lines);
        break;
      }
      case 'remove_item': {
        const n = targetBill(intent.bill_no);
        const bill = bills[n];
        if (!bill || bill.lines.length === 0) break;
        if (intent.bill_no !== undefined) active = n;
        putLines(
          n,
          intent.target === 'last'
            ? bill.lines.slice(0, -1)
            : bill.lines.filter((l) => l.shop_product_id !== intent.target && l.line_id !== intent.target),
        );
        break;
      }
      case 'set_qty': {
        const n = targetBill(intent.bill_no);
        const bill = bills[n];
        const existing = bill?.lines.find((l) => l.shop_product_id === intent.shop_product_id);
        const cat = catalogue.get(intent.shop_product_id);
        if (bill && existing) {
          putLines(
            n,
            bill.lines.map((l) => (l === existing ? { ...withQty(l, intent.qty), uncertain: false } : l)),
          );
          if (intent.bill_no !== undefined) active = n;
        } else if (cat) {
          // "Surf 3" when Surf is not on the bill yet: treat it as adding 3.
          putLines(n, [...ensureBill(n).lines, makeLine(cat, intent.qty, newId)]);
          active = n;
        }
        break;
      }
      case 'cancel_bill': {
        if (!isBillNo(intent.bill_no) || !bills[intent.bill_no]) break;
        const rest = { ...bills };
        delete rest[intent.bill_no];
        bills = rest;
        if (active === intent.bill_no) active = openBillNos({ bills, active })[0] ?? null;
        break;
      }
      case 'close_bill': {
        const n = intent.bill_no ?? active;
        if (n !== null && isBillNo(n) && (bills[n]?.lines.length ?? 0) > 0) closeRequested = n;
        break;
      }
      case 'mark_order_ready':
        ordersReady.push(intent.order_code);
        break;
      case 'ask_clarification':
        clarifications.push(intent);
        break;
      default:
        break; // query_stock / place_order are customer-only
    }
  }

  return { state: { bills, active }, clarifications, closeRequested, ordersReady };
}

/**
 * Pure: open bill lines at the catalogue's current rates. close_bill prices every line from the
 * database (customer order bills too), so the total on screen, spoken and in the QR must use the same
 * rates. Returns the same object when nothing changes.
 */
export function repriceBills(state: BillsState, catalogue: CatalogueIndex): BillsState {
  let bills = state.bills;
  for (const n of openBillNos(state)) {
    const bill = state.bills[n]!;
    const rateOf = (l: BillLine) => catalogue.get(l.shop_product_id)?.price_paise ?? l.rate_paise;
    if (bill.lines.every((l) => rateOf(l) === l.rate_paise)) continue;
    const lines = bill.lines.map((l) => (rateOf(l) === l.rate_paise ? l : withQty({ ...l, rate_paise: rateOf(l) }, l.qty)));
    bills = { ...bills, [n]: { ...bill, lines } };
  }
  return bills === state.bills ? state : { ...state, bills };
}

/** Pure: swap one line's product (choice chip tap). Keeps qty and position, clears the "?". */
export function replaceLineProduct(
  state: BillsState,
  billNo: BillNo,
  lineId: string,
  item: CatalogueItem,
): BillsState {
  const bill = state.bills[billNo];
  const old = bill?.lines.find((l) => l.line_id === lineId);
  if (!bill || !old) return state;
  const replaced: BillLine = {
    ...old,
    shop_product_id: item.shop_product_id,
    name: item.name,
    unit: lineUnit(item),
    rate_paise: item.price_paise,
    amount_paise: lineAmountPaise(old.qty, item.price_paise),
    confidence: 1,
    uncertain: false,
  };
  delete replaced.choices;
  const other = bill.lines.find((l) => l !== old && l.shop_product_id === item.shop_product_id);
  const lines = other
    ? bill.lines.filter((l) => l !== old).map((l) => (l === other ? withQty(l, l.qty + old.qty) : l))
    : bill.lines.map((l) => (l === old ? replaced : l));
  return { ...state, bills: { ...state.bills, [billNo]: { ...bill, lines } } };
}
