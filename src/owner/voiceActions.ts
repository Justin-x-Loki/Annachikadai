// Hands-free owner loop (audit 3.2, 3.10, F3): turns one voice reply into ordered steps and runs
// them. Bill edits go through the pure reducer (applyIntents.ts); everything with a side effect
// (pickup, close, payment, stock, briefing, order ready) is a step that is awaited in spoken order,
// so "4821 pickup, Bill 1 close, cash" loads the order first, then closes that bill, then pays it.
// No React and no direct I/O here: every effect is an injected dependency, so this is unit-tested.
import type { Intent, IntentOf } from '@shared/contracts/intents.ts';
import type { BillNo, PaymentMode, Uuid } from '@shared/contracts/types.ts';
import type { ExpiringItem as ServerExpiringItem, StockCount, VoiceResponse } from '@shared/contracts/voice.ts';
import { formatINR } from '@shared/money.ts';
import { freshStock, type DatedStock } from '@shared/stock.ts';

import { friendlyMessage } from '@/lib/errorText.ts';
import { getUiLanguage, t } from '@/lib/i18n.ts';
import { unitLabel } from '@/lib/lineQty.ts';
import type { ExpiringItem, PriceChange, StockAdjustment } from '@/lib/rpcTypes.ts';

import { billTotalPaise, type ApplyResult, type CatalogueIndex } from './applyIntents.ts';
import { expiringAnswer } from './briefing.ts';
import { echoFor } from './echo.ts';
import { istToday } from './expiry.ts';
import { packText, type ProductDraft } from './productDraft.ts';
import { SLOW_NETWORK_MESSAGE } from './rpcTimeout.ts';
import { billsExpired, formatStock, stockUnit } from './stock.ts';
import { cleanName } from './transcript.ts';

export type Clarification = IntentOf<'ask_clarification'>;
export type ReceiveItem = IntentOf<'receive_stock'>['items'][number];

export type Step =
  | { kind: 'bills'; intents: Intent[] }
  | { kind: 'pickup'; code: string }
  | { kind: 'paid'; mode: PaymentMode; inferred: boolean }
  | { kind: 'stock_query'; ids: Uuid[] }
  | { kind: 'receive'; items: ReceiveItem[] }
  | { kind: 'briefing'; action: 'play' | 'stop' }
  | { kind: 'set_price'; intent: IntentOf<'set_price'> }
  | { kind: 'add_product'; intent: IntentOf<'add_product'> }
  | { kind: 'navigate'; screen: OwnerScreen }
  | { kind: 'query_expiring' }
  | { kind: 'bill_total'; billNo: BillNo | null };

export type OwnerScreen = IntentOf<'navigate'>['screen'];

/** Groups consecutive bill edits; every other intent becomes its own step, in spoken order. */
export function splitIntents(intents: readonly Intent[]): Step[] {
  const steps: Step[] = [];
  const bills = (i: Intent) => {
    const last = steps[steps.length - 1];
    if (last?.kind === 'bills') last.intents.push(i);
    else steps.push({ kind: 'bills', intents: [i] });
  };
  for (const i of intents) {
    switch (i.type) {
      case 'pickup_order':
        steps.push({ kind: 'pickup', code: i.order_code });
        break;
      case 'mark_paid':
        steps.push({ kind: 'paid', mode: i.mode, inferred: i.mode_inferred === true });
        break;
      case 'query_stock': {
        const ids = i.shop_product_ids.length > 0 ? i.shop_product_ids : i.shop_product_id ? [i.shop_product_id] : [];
        if (ids.length > 0) steps.push({ kind: 'stock_query', ids });
        break;
      }
      case 'receive_stock':
        steps.push({ kind: 'receive', items: i.items });
        break;
      case 'briefing':
        steps.push({ kind: 'briefing', action: i.action });
        break;
      case 'set_price':
        steps.push({ kind: 'set_price', intent: i });
        break;
      case 'add_product':
        steps.push({ kind: 'add_product', intent: i });
        break;
      case 'navigate':
        steps.push({ kind: 'navigate', screen: i.screen });
        break;
      case 'query_expiring':
        steps.push({ kind: 'query_expiring' });
        break;
      case 'bill_total':
        steps.push({ kind: 'bill_total', billNo: (i.bill_no as BillNo | undefined) ?? null });
        break;
      case 'place_order':
        break; // customer only
      default:
        bills(i); // switch / add / remove / set_qty / cancel / close / order ready / clarification
    }
  }
  return steps;
}

export interface OwnerVoiceDeps {
  catalogue: CatalogueIndex;
  /** Applies bill edits to the store; `changed` is true when an undo snapshot was pushed. */
  applyBills(intents: readonly Intent[]): ApplyResult & { changed: boolean };
  undoBills(): void;
  markOrderReady(code: string): Promise<unknown>;
  /** Free-slot check, rpc pickup_order, load into a new bill (src/owner/pickup.ts). */
  pickup(code: string): Promise<{ billNo: BillNo }>;
  /** Opens the close sheet in hands-free mode (QR + countdown). Null when the bill has no lines. */
  startClose(billNo: BillNo): { billNo: BillNo; totalPaise: number } | null;
  /** Cancels the close while it is still counting down. False when it is too late (already closing / closed). */
  undoClose(): boolean;
  /** The bill whose close sheet is open and not paid yet. */
  awaitingPayment(): { billNo: BillNo } | null;
  /** Closes now if still counting down, then rpc mark_bill_paid. Throws on failure. */
  pay(mode: PaymentMode): Promise<void>;
  /** The bill on the payment sheet (closed, not paid yet): "total evlo" then means that bill. */
  dueTotal?(): { billNo: BillNo; totalPaise: number } | null;
  /** "New total for Bill 1: ₹124" once, when the server closed the bill at another total than was
   *  shown or said; null otherwise. */
  newTotal?(): string | null;
  /** `expiresOn` (YYYY-MM-DD) only when the receipt carried one (needs migration 0016). */
  receive(shopProductId: Uuid, qty: number, expiresOn?: string): Promise<StockAdjustment>;
  unreceive(shopProductId: Uuid, qty: number): Promise<StockAdjustment>;
  briefing(action: 'play' | 'stop'): void;
  /** Live stock when known (Realtime levels, else the loaded catalogue). */
  stockOf(shopProductId: Uuid): number | null;
  /** Live stock with its expiry (0021), for "only expired stock left". */
  datedStockOf?(shopProductId: Uuid): DatedStock | null;
  /** rpc set_price. Also used by Undo with the old price. */
  setPrice(shopProductId: Uuid, pricePaise: number): Promise<PriceChange>;
  /** The one item the previous voice command touched (context.last_action), for "onnu 50 rs". */
  lastItem(): { shop_product_id?: Uuid; name: string } | null;
  /** Type of the previous voice command's last_action ("onnu 50 rs" after a bill line asks first). */
  lastActionType?(): 'add_items' | 'receive_stock' | 'add_product' | null;
  /** rpc set_expiry: Undo of a dated receipt puts the shelf's previous expiry back. */
  restoreExpiry?(shopProductId: Uuid, expiresOn: string | null): Promise<unknown>;
  /** Name of the new item waiting on the confirm card, or null. */
  pendingProduct(): string | null;
  /** rpc get_expiring (client copy; used when the reply carries no list). */
  getExpiring(): Promise<readonly SpokenExpiring[]>;
}

/** What the spoken expiring line needs of a row; the quantity is there with 0021. */
export type SpokenExpiring = Pick<ExpiringItem, 'shop_product_id' | 'name' | 'days_left'> &
  Partial<Pick<ExpiringItem, 'expiry_qty' | 'expired_qty' | 'unit' | 'is_loose'>>;

/** add_product waiting for the owner's Confirm (ProductConfirmCard). */
export interface ProductProposal {
  draft: ProductDraft;
  alternatives: { id: Uuid; label: string }[];
  source: 'voice' | 'image';
  /** Barcode seen with the photo: Confirm saves it on the new item; an alternative chip attaches it. */
  gtin?: string;
  /** Scan UX: opened by tapping the "not linked" barcode chip (an empty card the owner fills). */
  fromBarcode?: boolean;
  /** Voice new item: the field the app last asked for by voice (sent as context.new_item.ask, so
   *  the next sentence fills it). Absent when name, quantity and price are all on the card. */
  ask?: NewItemField;
}

/** Voice new item: the fields the app asks for, in this order. */
export type NewItemField = 'name' | 'qty' | 'price';

/** The first of name / quantity / price still empty on the card, or null when all three are there. */
export function nextNewItemField(d: ProductDraft): NewItemField | null {
  if (!d.name.trim()) return 'name';
  if (!d.qty.trim()) return 'qty';
  if (!d.rate.trim()) return 'price';
  return null;
}

/**
 * A spoken answer to the card's question, merged into the open card: every field the answer filled
 * replaces the card's, the rest stays. A pack nobody said is "1 pcs" (sold per piece; editable), so
 * "seri" can save the card. Keeps the card's barcode; new look-alikes only come with a new name.
 */
export function mergeProposal(prev: ProductProposal | null, next: ProductProposal): ProductProposal {
  const base = prev ?? next;
  const draft: ProductDraft = { ...base.draft };
  if (prev) {
    for (const k of ['name', 'brand', 'pack', 'rate', 'mrp', 'qty', 'expiry'] as const) {
      if (next.draft[k].trim()) draft[k] = next.draft[k];
    }
    if (next.draft.pack.trim() || next.draft.is_loose) {
      draft.is_loose = next.draft.is_loose;
      draft.unit = next.draft.unit;
    }
  }
  if (!draft.is_loose && !draft.pack.trim()) draft.pack = packText(1, 'pcs');
  const renamed = Boolean(prev && next.draft.name.trim());
  const out: ProductProposal = {
    ...base,
    draft,
    alternatives: !prev || renamed ? next.alternatives : prev.alternatives,
  };
  const gtin = prev?.gtin ?? next.gtin;
  if (gtin) out.gtin = gtin;
  const ask = nextNewItemField(draft);
  if (ask) out.ask = ask;
  else delete out.ask;
  return out;
}

/** The spoken question for a missing field ("Tiger biscuit: how many came in?"). */
export function newItemQuestion(d: ProductDraft, field: NewItemField): string {
  const name = cleanName(d.name.trim());
  if (field === 'name') return t('voice.newItemAskName');
  return t(field === 'qty' ? 'voice.newItemAskQty' : 'voice.newItemAskRate', { name });
}

/** Every field is on the card: read it back and ask for "seri". */
export function newItemReadyText(d: ProductDraft): string {
  const rupees = Number(d.rate.replace(/[₹,\s]/g, ''));
  const price = Number.isFinite(rupees) ? formatINR(Math.round(rupees * 100)) : d.rate;
  return t('voice.newItemReady', { name: cleanName(d.name.trim()), qty: `${d.qty.trim()} ${d.is_loose ? d.unit : ''}`.trim(), price });
}

/** A price picked by price (needs_confirm): one tap (or "seri" / "haan") applies it. */
export interface PriceConfirm {
  shop_product_id: Uuid;
  name: string;
  /** The rate now, so the question can say what changes ("from ₹10 to ₹500?"). */
  old_price_paise: number;
  price_paise: number;
}

export interface UndoAction {
  label: string;
  run(): void | Promise<void>;
}

export interface StockLine {
  shop_product_id: Uuid;
  text: string;
  /** Scan UX: a receipt that was written (the scan sheet says "Matched: X, +10. Stock 34."). */
  received?: { name: string; qty: string; stock: string };
}

export interface VoiceOutcome {
  /** The one feedback line for the counter. */
  text: string;
  kind: 'ok' | 'error' | 'ask';
  /** What to say aloud, or null for silence (briefing plays, nothing to say). */
  speak: string | null;
  /** True when `speak` was built on the client (prompts, errors) in the owner's UI language, not the
   *  server echo. (The name is historical: these used to be English only.) */
  speakEnglish: boolean;
  clarifications: Clarification[];
  /** Exact counts and stock read-backs, one line per item. */
  stock: StockLine[];
  undo: UndoAction | null;
  /** Screen to show after the steps (pickup loads a bill: show the counter; navigate). */
  goTo: OwnerScreen | null;
  /** add_product: open the confirm card with this. */
  proposal?: ProductProposal;
  /** set_price with needs_confirm: ask before writing. */
  priceConfirm?: PriceConfirm;
  /** "onnu 50 rs" while a new item waits on the confirm card: fill in its rate (paise). */
  fillPrice?: number;
  /** query_expiring: switch the Stock screen to its Expiring filter. */
  showExpiring?: boolean;
  /** The catalogue changed (price): reload it. */
  catalogueChanged?: boolean;
}

/** add_product intent -> confirm-card draft. */
export function draftFromIntent(i: IntentOf<'add_product'>): ProductDraft {
  const loose = i.is_loose === true;
  const unit = i.unit ?? 'pcs';
  const rupees = (p: number | null | undefined) => (p ? String(Math.round(p) / 100) : '');
  return {
    name: i.name,
    brand: i.brand ?? '',
    pack: loose ? '' : packText(i.pack_size, unit),
    is_loose: loose,
    unit: loose ? (unit === 'l' || unit === 'ml' ? 'l' : 'kg') : unit,
    rate: rupees(i.price_paise),
    mrp: rupees(i.mrp_paise),
    qty: i.qty !== undefined ? String(i.qty) : '',
    expiry: i.expiry ?? '',
  };
}

/** The spoken "what is expiring" line (at most 3 names), in the UI language. */
export function expiringSpeech(items: readonly Omit<SpokenExpiring, 'shop_product_id'>[]): string {
  if (items.length === 0) return t('voice.expiringNone');
  return expiringAnswer(items as ExpiringItem[], getUiLanguage()) ?? t('voice.expiringNone');
}

/** Server-shaped expiring rows -> the fields the client list needs. */
export function fromServerExpiring(rows: readonly ServerExpiringItem[]): SpokenExpiring[] {
  return rows.map((r) => ({
    shop_product_id: r.shop_product_id,
    name: r.name,
    days_left: r.days_left,
    expiry_qty: r.qty,
    ...(r.unit ? { unit: r.unit, is_loose: r.unit !== 'pcs' } : {}),
  }));
}

/** Shown and spoken: never a raw provider or network error. */
const errText = (e: unknown): string => {
  if (!(e instanceof Error) || !e.message) return t('common.error');
  return e.message === SLOW_NETWORK_MESSAGE ? t('net.slow') : friendlyMessage(e.message);
};

function countLine(c: StockCount): StockLine {
  const n = formatStock(c.stock);
  return {
    shop_product_id: c.shop_product_id,
    text:
      c.stock <= 0
        ? t('voice.outOfStock', { name: cleanName(c.name) })
        : t('voice.left', { name: cleanName(c.name), n, unit: unitLabel(c.unit, c.name) }),
  };
}

/** "Bill 1 paid: Cash", or for khata / udhaar "Bill 1: credit (unpaid)". */
export function paidText(billNo: number, mode: PaymentMode): string {
  return mode === 'credit' ? t('pay.onCredit', { n: billNo }) : t('voice.paid', { n: billNo, mode: payModeLabel(mode) });
}

/** UPI / Cash / Credit in the UI language. */
export function payModeLabel(mode: PaymentMode): string {
  return t(mode === 'upi' ? 'pay.upi' : mode === 'cash' ? 'pay.cash' : 'pay.credit');
}

export function closePromptText(billNo: BillNo, totalPaise: number): string {
  return t('voice.closePrompt', { n: billNo, total: formatINR(totalPaise) });
}

/**
 * Runs the steps in order. `resp` is the voice reply (null for a chip tap): its echo is used for
 * the feedback when every step succeeded and nothing needs a client-built prompt.
 */
export async function runSteps(
  steps: readonly Step[],
  deps: OwnerVoiceDeps,
  resp: Pick<VoiceResponse, 'echo_text' | 'intents' | 'resolved'> | null,
): Promise<VoiceOutcome> {
  const errors: string[] = [];
  const asks: string[] = [];
  const notes: string[] = [];
  const stock: StockLine[] = [];
  const clarifications: Clarification[] = [];
  let closePrompt: string | null = null;
  let undo: UndoAction | null = null;
  let goTo: VoiceOutcome['goTo'] = null;
  let briefingPlay = false;
  /** Client-built lines that replace the server echo (expiring list, price confirm). */
  const says: string[] = [];
  /** Shown and spoken after the echo (above-MRP warning). */
  const warnings: string[] = [];
  let proposal: ProductProposal | undefined;
  let priceConfirm: PriceConfirm | undefined;
  let fillPrice: number | undefined;
  let showExpiring = false;
  let catalogueChanged = false;
  /** An item was refused for no stock: the server echo would claim it was added. */
  let dropEcho = false;
  const nameOf = (id: Uuid) => {
    const item = deps.catalogue.get(id);
    return item ? cleanName(item.name) : t('voice.item');
  };

  for (const step of steps) {
    switch (step.kind) {
      case 'bills': {
        // Out-of-stock guard: an item with no usable (non-expired) stock never goes on a bill.
        // The server echo counted those items, so it is not used: "Bill 1: ₹40" (if anything is on
        // the bill) then "Maggi Masala Noodles: no stock. Not added to the bill."
        const guard = dropOutOfStock(step.intents, deps);
        if (guard.blocked.length > 0) {
          dropEcho = true;
          warnings.push(...guard.blocked.map((name) => t('voice.noStock', { name })));
        }
        if (guard.intents.length === 0) break;
        const r = deps.applyBills(guard.intents);
        if (guard.blocked.length > 0) {
          const n = r.state.active;
          const bill = n !== null ? r.state.bills[n] : undefined;
          if (n !== null && bill && bill.lines.length > 0) says.push(t('voice.billTotal', { n, total: formatINR(billTotalPaise(bill)) }));
        }
        clarifications.push(...r.clarifications);
        if (r.changed) undo = { label: t('common.undo'), run: deps.undoBills };
        warnings.push(...expiredLines(step.intents, r, deps));
        for (const code of r.ordersReady) {
          try {
            await deps.markOrderReady(code);
          } catch (e) {
            errors.push(t('voice.orderError', { code, error: errText(e) }));
          }
        }
        const closeIntent = step.intents.find((i): i is IntentOf<'close_bill'> => i.type === 'close_bill');
        if (r.closeRequested !== null) {
          const c = deps.startClose(r.closeRequested);
          if (c) {
            closePrompt = closePromptText(c.billNo, c.totalPaise);
            const closingNo = c.billNo;
            undo = {
              label: t('voice.undoClose'),
              run: () => {
                // After the countdown the bill is written: never report "Undone" for it.
                if (!deps.undoClose()) throw new Error(t('voice.alreadyClosed', { n: closingNo }));
              },
            };
          }
        } else if (closeIntent) {
          const n = closeIntent.bill_no ?? r.state.active;
          errors.push(n ? t('voice.nothingToClose', { n }) : t('voice.noBillToClose'));
        }
        break;
      }
      case 'pickup': {
        try {
          const { billNo } = await deps.pickup(step.code);
          notes.push(t('voice.orderToBill', { code: step.code, n: billNo }));
          undo = { label: t('common.undo'), run: deps.undoBills };
          goTo = 'counter';
        } catch (e) {
          errors.push(errText(e));
        }
        break;
      }
      case 'paid': {
        const waiting = deps.awaitingPayment();
        if (!waiting) {
          errors.push(t(step.mode === 'credit' ? 'voice.noBillForCredit' : 'voice.noBillWaiting'));
        } else if (step.inferred) {
          // The speaker named no mode ("paid", "panam vandhachu"): ask, never assume.
          asks.push(t('voice.upiOrCash', { n: waiting.billNo }));
        } else {
          try {
            await deps.pay(step.mode);
            closePrompt = null;
            undo = null; // a payment is final
            const changed = deps.newTotal?.();
            if (changed) says.push(changed);
            (changed ? says : notes).push(paidText(waiting.billNo, step.mode));
          } catch (e) {
            errors.push(errText(e));
          }
        }
        break;
      }
      case 'bill_total': {
        // The server's echo has the open bills; a closed one waiting for payment only this device knows.
        const due = deps.dueTotal?.();
        if (due && (step.billNo ?? due.billNo) === due.billNo) says.push(t('voice.billTotal', { n: due.billNo, total: formatINR(due.totalPaise) }));
        break;
      }
      case 'stock_query': {
        const counts = (resp?.resolved?.stock_counts ?? []).filter((c) => step.ids.includes(c.shop_product_id));
        if (counts.length > 0) {
          stock.push(...counts.map(countLine));
        } else {
          // No exact count from the server (a chip tap, or an older function): use the live level.
          for (const id of step.ids) {
            const item = deps.catalogue.get(id);
            const n = deps.stockOf(id);
            if (!item || n === null) continue;
            stock.push({
              shop_product_id: id,
              text:
                n <= 0
                  ? t('voice.outOfStock', { name: cleanName(item.name) })
                  : t('voice.left', { name: cleanName(item.name), n: formatStock(n), unit: stockUnit(item) }),
            });
          }
          if (stock.length === 0) errors.push(t('voice.cantReadStock'));
        }
        break;
      }
      case 'receive': {
        const done: ReceiveItem[] = [];
        /**
         * Dated receipts that moved the shelf's expiry: Undo puts the previous date back. Not with
         * batches (0021): there Undo takes back this delivery and its date together.
         */
        const dates = new Map<Uuid, string | null>();
        for (const it of step.items) {
          try {
            const res = it.expiry ? await deps.receive(it.shop_product_id, it.qty, it.expiry) : await deps.receive(it.shop_product_id, it.qty);
            done.push(it);
            if (it.expiry && !res.batches && res.previous_expires_on !== undefined && res.previous_expires_on !== (res.expires_on ?? null) && !dates.has(it.shop_product_id)) {
              dates.set(it.shop_product_id, res.previous_expires_on);
            }
            const item = deps.catalogue.get(it.shop_product_id);
            const unit = item ? stockUnit(item) : '';
            stock.push({
              shop_product_id: it.shop_product_id,
              text: `${nameOf(it.shop_product_id)}: +${formatStock(it.qty)} → ${formatStock(Number(res.stock))} ${unit}`.trim(),
              received: {
                name: nameOf(it.shop_product_id),
                qty: formatStock(it.qty),
                stock: `${formatStock(Number(res.stock))} ${item?.is_loose ? unit : ''}`.trim(),
              },
            });
          } catch (e) {
            errors.push(`${nameOf(it.shop_product_id)}: ${errText(e)}`);
            break;
          }
        }
        if (done.length > 0) {
          undo = {
            label: t('voice.undoStock'),
            run: async () => {
              for (const it of [...done].reverse()) await deps.unreceive(it.shop_product_id, it.qty);
              // adjust_stock keeps the receipt's (earlier) date after the stock goes back down.
              for (const [id, prev] of dates) {
                try {
                  await deps.restoreExpiry?.(id, prev);
                } catch {
                  // the shelf emptied meanwhile (the date is cleared anyway) or the rpc is missing
                }
              }
            },
          };
        }
        break;
      }
      case 'briefing':
        deps.briefing(step.action);
        if (step.action === 'play') briefingPlay = true;
        break;
      case 'set_price': {
        const { intent } = step;
        let id = intent.shop_product_id;
        if (!id && intent.applies_to === 'last_item') {
          const pending = deps.pendingProduct();
          if (pending) {
            fillPrice = intent.price_paise;
            says.push(t('voice.pendingRate', { name: pending, price: formatINR(intent.price_paise) }));
            break;
          }
          id = deps.lastItem()?.shop_product_id;
        }
        const target = id ? deps.catalogue.get(id) : undefined;
        if (!id || !target) {
          asks.push(t('voice.whichItemRate'));
          break;
        }
        // Ask before writing when the rate moves more than 3x, or when "onnu 50 rs" would land on a
        // bill line (the last command billed an item): "rendu 20 rupees" at the counter is a sale,
        // not a new catalogue rate.
        const ratio = target.price_paise > 0 ? intent.price_paise / target.price_paise : 1;
        const jump = ratio > PRICE_JUMP_FACTOR || ratio < 1 / PRICE_JUMP_FACTOR;
        const afterBillLine = intent.applies_to === 'last_item' && deps.lastActionType?.() === 'add_items';
        if (intent.needs_confirm || jump || afterBillLine) {
          priceConfirm = { shop_product_id: id, name: nameOf(id), old_price_paise: target.price_paise, price_paise: intent.price_paise };
          asks.push(t('voice.confirmRate', { name: nameOf(id), old: formatINR(target.price_paise), price: formatINR(intent.price_paise) }));
          break;
        }
        const r = await applyPrice(deps, id, intent.price_paise, nameOf(id));
        if ('error' in r) {
          errors.push(r.error);
          break;
        }
        catalogueChanged = true;
        undo = r.undo;
        if (r.warning) warnings.push(r.warning);
        if (!resp || !echoFor(resp)) says.push(r.said);
        break;
      }
      case 'add_product':
        // Never written blindly: the confirm card (or "seri" / "haan") decides.
        proposal = {
          draft: draftFromIntent(step.intent),
          alternatives: (step.intent.alternatives ?? []).map((a) => ({ id: a.shop_product_id, label: a.label })),
          source: step.intent.source ?? 'voice',
          ...(step.intent.gtin ? { gtin: step.intent.gtin } : {}),
        };
        break;
      case 'navigate':
        goTo = step.screen;
        break;
      case 'query_expiring': {
        let list: SpokenExpiring[] | null = resp?.resolved?.expiring ? fromServerExpiring(resp.resolved.expiring) : null;
        if (!list) {
          try {
            list = [...(await deps.getExpiring())];
          } catch {
            list = null;
          }
        }
        if (list) says.push(expiringSpeech(list));
        showExpiring = true;
        goTo = 'stock';
        break;
      }
    }
  }

  const base = {
    clarifications,
    stock,
    undo,
    goTo,
    ...(proposal ? { proposal } : {}),
    ...(priceConfirm ? { priceConfirm } : {}),
    ...(fillPrice !== undefined ? { fillPrice } : {}),
    ...(showExpiring ? { showExpiring } : {}),
    ...(catalogueChanged ? { catalogueChanged } : {}),
  };
  const warn = warnings.join(' ');
  // "Bill 1, 3 items, ₹177. Amul Fresh Paneer: only expired stock left.": two sentences, also when spoken.
  const withWarn = (x: string) => (x && warn && !/[.?!।]$/.test(x) ? `${x}. ${warn}` : [x, warn].filter(Boolean).join(' '));
  if (errors.length > 0) {
    const text = withWarn(errors.join(' '));
    return { ...base, text, kind: 'error', speak: text, speakEnglish: true };
  }
  if (asks.length > 0) {
    const text = withWarn(asks.join(' '));
    return { ...base, text, kind: 'ask', speak: text, speakEnglish: true };
  }
  if (closePrompt) {
    const text = withWarn(closePrompt);
    return { ...base, text, kind: 'ok', speak: text, speakEnglish: true };
  }
  if (says.length > 0) {
    const text = withWarn(says.join(' '));
    return { ...base, text, kind: 'ok', speak: briefingPlay ? null : text, speakEnglish: true };
  }
  const echo = resp && !dropEcho ? echoFor(resp) : '';
  if (echo) {
    const kind = clarifications.length > 0 || proposal ? 'ask' : 'ok';
    if (warn) {
      // The echo is server-written in the reply language; the warning is client-built in the UI
      // language, which is the same language whenever the request sent ui_language.
      const text = withWarn(echo);
      return { ...base, text, kind, speak: briefingPlay ? null : text, speakEnglish: true };
    }
    return { ...base, text: echo, kind, speak: briefingPlay ? null : echo, speakEnglish: false };
  }
  const text = withWarn([...notes, ...stock.map((s) => s.text)].join('. '));
  return { ...base, text, kind: proposal ? 'ask' : 'ok', speak: briefingPlay || !text ? null : text, speakEnglish: true };
}

/** Usable stock of an item: non-expired stock when its dates are known, else the live count; null
 *  when unknown (catalogue not loaded, item missing), so it is billed as before. */
export function usableStock(id: Uuid, deps: Pick<OwnerVoiceDeps, 'catalogue' | 'stockOf' | 'datedStockOf'>, today: string = istToday()): number | null {
  if (!deps.catalogue.has(id)) return null;
  const level = deps.datedStockOf?.(id);
  if (level) return freshStock(level, today);
  const n = deps.stockOf(id);
  return n === null || n === undefined || !Number.isFinite(Number(n)) ? null : Number(n);
}

/**
 * Drops add_items lines for items with no usable stock (0 or less) and returns their names; other
 * lines and intents pass through unchanged. An add_items left with no lines is dropped.
 */
export function dropOutOfStock(
  intents: readonly Intent[],
  deps: Pick<OwnerVoiceDeps, 'catalogue' | 'stockOf' | 'datedStockOf'>,
  today: string = istToday(),
): { intents: Intent[]; blocked: string[] } {
  const blocked: string[] = [];
  const out: Intent[] = [];
  for (const i of intents) {
    if (i.type !== 'add_items') {
      out.push(i);
      continue;
    }
    const items = i.items.filter((x) => {
      const n = usableStock(x.shop_product_id, deps, today);
      if (n !== null && n <= 0) {
        const name = cleanName(deps.catalogue.get(x.shop_product_id)!.name);
        if (!blocked.includes(name)) blocked.push(name);
        return false;
      }
      return true;
    });
    if (items.length === i.items.length) out.push(i);
    else if (items.length > 0) out.push({ ...i, items });
  }
  return { intents: out, blocked };
}

/** "Amul Fresh Paneer: only expired stock left" for each item just billed beyond its good stock. */
function expiredLines(intents: readonly Intent[], r: ApplyResult, deps: Pick<OwnerVoiceDeps, 'catalogue' | 'datedStockOf'>): string[] {
  const ids = new Set(intents.flatMap((i) => (i.type === 'add_items' ? i.items.map((x) => x.shop_product_id) : i.type === 'set_qty' ? [i.shop_product_id] : [])));
  const today = istToday();
  return [...ids].flatMap((id) => {
    const item = deps.catalogue.get(id);
    const level = deps.datedStockOf?.(id);
    const billed = Math.max(0, ...Object.values(r.state.bills).flatMap((b) => (b?.lines ?? []).filter((l) => l.shop_product_id === id).map((l) => l.qty)));
    if (!item || !level || !billsExpired(level, billed, today)) return [];
    const good = freshStock(level, today);
    const name = cleanName(item.name);
    return [good > 0 ? t('voice.partExpired', { name, n: `${formatStock(good)} ${stockUnit(item)}` }) : t('voice.onlyExpired', { name })];
  });
}

/** set_price with Undo (back to the old price) and the above-MRP warning (0018). */
export async function applyPrice(
  deps: Pick<OwnerVoiceDeps, 'setPrice'>,
  id: Uuid,
  pricePaise: number,
  name: string,
): Promise<{ said: string; undo: UndoAction; warning: string | null } | { error: string }> {
  try {
    const res = await deps.setPrice(id, pricePaise);
    const old = res.old_price_paise;
    return {
      said: t('voice.rateSet', { name, price: formatINR(res.price_paise) }),
      undo: {
        label: t('voice.undoRate'),
        run: async () => {
          await deps.setPrice(id, old);
        },
      },
      warning: res.above_mrp ? t('voice.aboveMrp', { name, mrp: formatINR(res.mrp_paise) }) : null,
    };
  } catch (e) {
    return { error: `${name}: ${errText(e)}` };
  }
}

/** One voice reply, start to finish. */
export function runIntents(
  resp: Pick<VoiceResponse, 'echo_text' | 'intents' | 'resolved'>,
  deps: OwnerVoiceDeps,
): Promise<VoiceOutcome> {
  return runSteps(splitIntents(resp.intents), deps, resp);
}

/** set_price that moves the rate more than this factor is confirmed first (same as the server). */
export const PRICE_JUMP_FACTOR = 3;

export type ChipResult = { steps: Step[] } | { needQty: Uuid } | { askAgain: true };

/**
 * A choice-chip tap on a clarification. `then` decides what the chosen option does: add to the
 * bill, set a quantity, show its stock, receive stock (with the heard expiry), or set its rate.
 * An unknown `then` (a newer server) does nothing and asks again: it never falls through to
 * add_items, which would put the item on a bill.
 */
export function clarificationChoice(c: Clarification, choiceId: Uuid, deps: Pick<OwnerVoiceDeps, 'catalogue'>): ChipResult | null {
  const item = deps.catalogue.get(choiceId);
  if (!item) return null;
  const then: string = c.then;
  switch (then) {
    case 'query_stock':
      return { steps: [{ kind: 'stock_query', ids: [choiceId] }] };
    case 'receive_stock':
      return c.qty
        ? { steps: [{ kind: 'receive', items: [{ shop_product_id: choiceId, qty: c.qty, ...(c.expiry ? { expiry: c.expiry } : {}) }] }] }
        : { needQty: choiceId };
    case 'set_qty':
      return {
        steps: [{ kind: 'bills', intents: [{ type: 'set_qty', ...(c.bill_no ? { bill_no: c.bill_no } : {}), shop_product_id: choiceId, qty: c.qty ?? 1 }] }],
      };
    case 'remove_item':
      return { steps: [{ kind: 'bills', intents: [{ type: 'remove_item', ...(c.bill_no ? { bill_no: c.bill_no } : {}), target: choiceId }] }] };
    case 'set_price':
      // The chip is the confirmation: no second "confirm?" for the price.
      return c.price_paise ? { steps: [{ kind: 'set_price', intent: { type: 'set_price', shop_product_id: choiceId, price_paise: c.price_paise } }] } : { askAgain: true };
    case 'add_items':
      return {
        steps: [
          {
            kind: 'bills',
            intents: [
              {
                type: 'add_items',
                ...(c.bill_no ? { bill_no: c.bill_no } : {}),
                items: [{ shop_product_id: choiceId, qty: c.qty ?? 1, unit: item.unit, spoken: c.spoken_phrase, confidence: 1 }],
              },
            ],
          },
        ],
      };
    default:
      return { askAgain: true };
  }
}

/** The pending receipt expiry of a "how many came in?" prompt, from its clarification. */
export type QtyPromptExpiry = string | null | undefined;

/**
 * What the previous command did, for context.last_action ("onnu 50 rs"). Last add / receive /
 * add_product wins; null when the reply had none of them.
 */
export function lastActionOf(
  intents: readonly Intent[],
  catalogue: CatalogueIndex,
): { type: 'add_items' | 'receive_stock' | 'add_product'; items: { shop_product_id?: Uuid; name: string }[] } | null {
  for (let k = intents.length - 1; k >= 0; k--) {
    const i = intents[k]!;
    const label = (id: Uuid) => cleanName(catalogue.get(id)?.name ?? id);
    if (i.type === 'add_items' && i.items.length > 0)
      return { type: 'add_items', items: i.items.slice(0, 20).map((x) => ({ shop_product_id: x.shop_product_id, name: label(x.shop_product_id) })) };
    if (i.type === 'receive_stock' && i.items.length > 0)
      return { type: 'receive_stock', items: i.items.slice(0, 20).map((x) => ({ shop_product_id: x.shop_product_id, name: label(x.shop_product_id) })) };
    if (i.type === 'add_product') return { type: 'add_product', items: [{ name: i.name }] };
  }
  return null;
}

/** "seri" / "haan" / "ok" / "save" / "add pannu" -> yes, "venda" / "nahi" / "cancel" / "rehne do" /
 *  "close" -> no; anything longer -> null. The server's card words (new-item.ts cardAnswer) are a
 *  subset of these. */
const YES = new Set(['seri', 'sari', 'sariya', 'seriya', 'ok', 'okay', 'okey', 'haan', 'han', 'haa', 'ha', 'haanji', 'ji', 'yes', 'yeah', 'yep', 'confirm', 'confirmed', 'save', 'add', 'aama', 'aamaa', 'aam', 'theek', 'thik', 'done', 'podu', 'சரி', 'ஆமா', 'ஆமாம்', 'ஓகே', 'हाँ', 'हां', 'हा', 'ठीक', 'ओके', 'जी']);
const NO = new Set(['venda', 'vendaam', 'vendam', 'vendaa', 'venaam', 'venam', 'nahi', 'nahin', 'nai', 'na', 'no', 'nope', 'cancel', 'illa', 'illai', 'rehne', 'close', 'வேண்டாம்', 'வேணாம்', 'இல்லை', 'नहीं', 'नही', 'ना', 'रद्द']);
const FILLER = new Set(['hai', 'pannu', 'pannunga', 'pannidu', 'pannikko', 'karo', 'kar', 'do', 'it', 'please', 'sir', 'anna', 'bhai', 'है', 'करो', 'பண்ணு']);
export function yesNo(text: string): 'yes' | 'no' | null {
  const words = text
    .toLowerCase()
    .replace(/[.,!?।"“”']/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0 || words.length > 4) return null;
  let yes = 0;
  let no = 0;
  for (const w of words) {
    if (YES.has(w)) yes++;
    else if (NO.has(w)) no++;
    else if (!FILLER.has(w)) return null;
  }
  if (no > 0 && yes === 0) return 'no';
  if (yes > 0 && no === 0) return 'yes';
  return null;
}

/** Quantities offered when a stock receipt was heard without a number. */
export const RECEIVE_QTY_CHOICES = [1, 5, 10, 25, 50] as const;

/**
 * Scan-fix: intents the app applies while the "Scan item" camera sheet is open. The server's scan
 * mode never sends a bill intent, but an older deployed function (or a bug) might: as defence in
 * depth anything that would touch a bill or a payment is dropped here and reported in `blocked`.
 * A clarification whose chip would add to a bill becomes a stock receipt chip.
 */
const SCAN_SAFE = new Set<Intent['type']>(['receive_stock', 'set_price', 'add_product', 'ask_clarification', 'query_stock', 'query_expiring']);
/** Scan to bill: the bill-target sheet may add to a bill, but never writes stock. */
const SCAN_BILL_SAFE = new Set<Intent['type']>(['add_items', 'switch_bill', 'ask_clarification', 'query_stock', 'query_expiring']);

export interface ScanGuardOptions {
  /** What the open sheet is for (default 'stock'). */
  target?: 'stock' | 'bill';
  /** Target 'bill': the item the scanned barcode maps to in this app's catalogue (or the item of the
   *  "How many?" question asked about it); null when none. */
  billItemId?: Uuid | null;
}

export function scanSafeIntents(intents: readonly Intent[], opts: ScanGuardOptions = {}): { intents: Intent[]; blocked: Intent['type'][] } {
  const out: Intent[] = [];
  const blocked: Intent['type'][] = [];
  if (opts.target === 'bill') {
    // A bill line is allowed ONLY for the scanned item: every add_items line must be that item,
    // else every add_items / switch_bill of the reply is dropped.
    const id = opts.billItemId ?? null;
    const adds = intents.filter((i): i is IntentOf<'add_items'> => i.type === 'add_items');
    const billOk = id !== null && adds.length > 0 && adds.every((a) => a.items.every((x) => x.shop_product_id === id));
    for (const i of intents) {
      if (!SCAN_BILL_SAFE.has(i.type) || ((i.type === 'add_items' || i.type === 'switch_bill') && !billOk)) {
        blocked.push(i.type);
        continue;
      }
      out.push(i);
    }
    return { intents: out, blocked };
  }
  for (const i of intents) {
    if (!SCAN_SAFE.has(i.type)) {
      blocked.push(i.type);
      continue;
    }
    if (i.type === 'ask_clarification' && (i.then === 'add_items' || i.then === 'set_qty')) {
      const { bill_no: _bill, ...rest } = i;
      out.push({ ...rest, then: 'receive_stock' });
      continue;
    }
    out.push(i);
  }
  return { intents: out, blocked };
}

/** A scan-mode reply that only asks "How many came in?" (stock) / "How many?" (bill) about one item:
 *  the app shows its quantity chips (+1 / +5 / … or +1 / +2 / …) for that item straight away instead
 *  of a one-chip question. `bill`: the question is about adding to a bill (then 'add_items'). */
export function scanQtyQuestion(
  intents: readonly Intent[],
  target: 'stock' | 'bill' = 'stock',
): { shop_product_id: Uuid; expiry?: string | null; gtin?: string; bill?: { bill_no?: BillNo } } | null {
  const asks = intents.filter((x) => x.type === 'ask_clarification');
  if (asks.length !== 1) return null;
  const i = asks[0]!;
  const then = target === 'bill' ? 'add_items' : 'receive_stock';
  if (i.type !== 'ask_clarification' || i.then !== then || i.qty !== undefined || i.options.length !== 1) return null;
  if (target === 'bill') return { shop_product_id: i.options[0]!.shop_product_id, bill: i.bill_no ? { bill_no: i.bill_no as BillNo } : {} };
  return { shop_product_id: i.options[0]!.shop_product_id, ...(i.expiry ? { expiry: i.expiry } : {}), ...(i.gtin ? { gtin: i.gtin } : {}) };
}

/** Quantities offered by the bill-target sheet's "How many?" (a sale is small). */
export const BILL_QTY_CHOICES = [1, 2, 3, 5, 10] as const;
