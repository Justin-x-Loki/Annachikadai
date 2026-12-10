// Hands-free owner loop (audit 3.2, 3.10, F3): turns one voice reply into ordered steps and runs
// them. Bill edits go through the pure reducer (applyIntents.ts); everything with a side effect
// (pickup, close, payment, stock, briefing, order ready) is a step that is awaited in spoken order,
// so "4821 pickup, Bill 1 close, cash" loads the order first, then closes that bill, then pays it.
// No React and no direct I/O here: every effect is an injected dependency, so this is unit-tested.
import type { Intent, IntentOf } from '@shared/contracts/intents.ts';
import type { BillNo, PaymentMode, Uuid } from '@shared/contracts/types.ts';
import type { StockCount, VoiceResponse } from '@shared/contracts/voice.ts';
import { formatINR } from '@shared/money.ts';

import { t } from '@/lib/i18n.ts';
import { unitLabel } from '@/lib/lineQty.ts';
import type { StockAdjustment } from '@/lib/rpcTypes.ts';

import type { ApplyResult, CatalogueIndex } from './applyIntents.ts';
import { echoFor } from './echo.ts';
import { formatStock, stockUnit } from './stock.ts';
import { cleanName } from './transcript.ts';

export type Clarification = IntentOf<'ask_clarification'>;
export type ReceiveItem = IntentOf<'receive_stock'>['items'][number];

export type Step =
  | { kind: 'bills'; intents: Intent[] }
  | { kind: 'pickup'; code: string }
  | { kind: 'paid'; mode: PaymentMode; inferred: boolean }
  | { kind: 'stock_query'; ids: Uuid[] }
  | { kind: 'receive'; items: ReceiveItem[] }
  | { kind: 'briefing'; action: 'play' | 'stop' };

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
  receive(shopProductId: Uuid, qty: number): Promise<StockAdjustment>;
  unreceive(shopProductId: Uuid, qty: number): Promise<StockAdjustment>;
  briefing(action: 'play' | 'stop'): void;
  /** Live stock when known (Realtime levels, else the loaded catalogue). */
  stockOf(shopProductId: Uuid): number | null;
}

export interface UndoAction {
  label: string;
  run(): void | Promise<void>;
}

export interface StockLine {
  shop_product_id: Uuid;
  text: string;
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
  /** Screen to show after the steps (pickup loads a bill: show the counter). */
  goTo: 'counter' | null;
}

const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : t('common.error'));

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
  const nameOf = (id: Uuid) => {
    const item = deps.catalogue.get(id);
    return item ? cleanName(item.name) : t('voice.item');
  };

  for (const step of steps) {
    switch (step.kind) {
      case 'bills': {
        const r = deps.applyBills(step.intents);
        clarifications.push(...r.clarifications);
        if (r.changed) undo = { label: t('common.undo'), run: deps.undoBills };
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
          errors.push(t('voice.noBillWaiting'));
        } else if (step.inferred) {
          // The speaker named no mode ("paid", "panam vandhachu"): ask, never assume.
          asks.push(t('voice.upiOrCash', { n: waiting.billNo }));
        } else {
          try {
            await deps.pay(step.mode);
            closePrompt = null;
            undo = null; // a payment is final
            notes.push(t('voice.paid', { n: waiting.billNo, mode: payModeLabel(step.mode) }));
          } catch (e) {
            errors.push(errText(e));
          }
        }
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
        for (const it of step.items) {
          try {
            const res = await deps.receive(it.shop_product_id, it.qty);
            done.push(it);
            const item = deps.catalogue.get(it.shop_product_id);
            const unit = item ? stockUnit(item) : '';
            stock.push({
              shop_product_id: it.shop_product_id,
              text: `${nameOf(it.shop_product_id)}: +${formatStock(it.qty)} → ${formatStock(Number(res.stock))} ${unit}`.trim(),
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
            },
          };
        }
        break;
      }
      case 'briefing':
        deps.briefing(step.action);
        if (step.action === 'play') briefingPlay = true;
        break;
    }
  }

  const base = { clarifications, stock, undo, goTo };
  if (errors.length > 0) {
    const text = errors.join(' ');
    return { ...base, text, kind: 'error', speak: text, speakEnglish: true };
  }
  if (asks.length > 0) {
    const text = asks.join(' ');
    return { ...base, text, kind: 'ask', speak: text, speakEnglish: true };
  }
  if (closePrompt) return { ...base, text: closePrompt, kind: 'ok', speak: closePrompt, speakEnglish: true };
  const echo = resp ? echoFor(resp) : '';
  if (echo) {
    return { ...base, text: echo, kind: clarifications.length > 0 ? 'ask' : 'ok', speak: briefingPlay ? null : echo, speakEnglish: false };
  }
  const text = [...notes, ...stock.map((s) => s.text)].join('. ');
  return { ...base, text, kind: 'ok', speak: briefingPlay || !text ? null : text, speakEnglish: true };
}

/** One voice reply, start to finish. */
export function runIntents(
  resp: Pick<VoiceResponse, 'echo_text' | 'intents' | 'resolved'>,
  deps: OwnerVoiceDeps,
): Promise<VoiceOutcome> {
  return runSteps(splitIntents(resp.intents), deps, resp);
}

export type ChipResult = { steps: Step[] } | { needQty: Uuid };

/**
 * A choice-chip tap on a clarification. `then` decides what the chosen option does:
 * add to the bill, set a quantity, show its stock, or receive stock (never added to a bill).
 */
export function clarificationChoice(c: Clarification, choiceId: Uuid, deps: Pick<OwnerVoiceDeps, 'catalogue'>): ChipResult | null {
  const item = deps.catalogue.get(choiceId);
  if (!item) return null;
  switch (c.then) {
    case 'query_stock':
      return { steps: [{ kind: 'stock_query', ids: [choiceId] }] };
    case 'receive_stock':
      return c.qty ? { steps: [{ kind: 'receive', items: [{ shop_product_id: choiceId, qty: c.qty }] }] } : { needQty: choiceId };
    case 'set_qty':
      return {
        steps: [{ kind: 'bills', intents: [{ type: 'set_qty', ...(c.bill_no ? { bill_no: c.bill_no } : {}), shop_product_id: choiceId, qty: c.qty ?? 1 }] }],
      };
    case 'add_items':
    default:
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
  }
}

/** Quantities offered when a stock receipt was heard without a number. */
export const RECEIVE_QTY_CHOICES = [1, 5, 10, 25, 50] as const;
