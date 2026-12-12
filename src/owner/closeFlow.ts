// Close-and-pay flow behind CloseBillSheet (audit 3.10, F3). One store so a tap and a voice
// command drive the same sheet:
//   tap "Close Bill N"   -> review -> "Close bill" tap -> closed (QR, UPI / Cash / Credit) -> paid
//   voice "Bill N close" -> countdown (QR shown, 5 s Undo) -> closed -> "cash" / "UPI" -> paid
// During the countdown nothing has been written: Undo just puts the sheet away and the bill stays
// open. A payment spoken during the countdown closes at once and then marks the bill paid.
import type { RpcReturns } from '@shared/contracts/rpc.ts';
import type { BillNo, OpenBill, PaymentMode, Shop } from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { markBillPaid } from '@/lib/db.ts';

import { RPC_TIMEOUT_MS, RpcTimeout, withTimeout } from './rpcTimeout.ts';
import { t } from '@/lib/i18n.ts';

export type Closed = RpcReturns<'close_bill'>;
export type ClosePhase = 'review' | 'countdown' | 'closing' | 'closed' | 'paid';

export const VOICE_CLOSE_UNDO_MS = 5_000;
/** How long "Paid" stays on the sheet before it puts itself away. */
export const PAID_LINGER_MS = 1_200;
export { RPC_TIMEOUT_MS };
/** English text of the close / payment timeouts (the UI shows t('close.timeout') / t('close.payTimeout')). */
export const CLOSE_TIMEOUT_MESSAGE = 'No reply from the server. Check the network, then tap Retry close bill.';
export const PAY_TIMEOUT_MESSAGE = 'No reply from the server. Check the network, then say or tap the payment again.';

export interface OpenCloseArgs {
  /** Snapshot of the bill: the store removes the bill once it is closed. */
  bill: OpenBill;
  shop: Pick<Shop, 'id' | 'name' | 'upi_vpa'>;
  /** Performs the close (billStore.closeBill: rpc close_bill, idempotent on client_bill_id). */
  close(): Promise<Closed>;
  /** Voice: skip the review, show the QR and close after the undo window. */
  voice?: boolean;
  countdownMs?: number;
  onClosed?(r: Closed): void;
  onPaid?(mode: PaymentMode, r: Closed): void;
}

export interface CloseFlowState {
  bill: OpenBill | null;
  shop: OpenCloseArgs['shop'] | null;
  phase: ClosePhase | null;
  result: Closed | null;
  error: string | null;
  /** Epoch ms when the countdown ends (voice close). */
  endsAt: number | null;
  paying: PaymentMode | null;
  paidMode: PaymentMode | null;
  /** The total the owner was last told: spoken when a voice close starts, on the sheet before a tap
   *  close. When `result.total_paise` differs, the new total is shown and said. */
  shownPaise: number | null;
  open(args: OpenCloseArgs): void;
  /** Rates changed while the sheet is open and nothing is written yet: take the bill's new lines. */
  refreshBill(bill: OpenBill): void;
  /** Runs the close now (review tap, countdown end, or a payment during the countdown). */
  confirm(): Promise<Closed | null>;
  /** Countdown only: cancel the close; the bill stays open. */
  undo(): boolean;
  /** Marks the bill paid, closing it first if needed. Throws with a message fit for a toast. */
  pay(mode: PaymentMode): Promise<void>;
  dismiss(): void;
}

const errMsg = (e: unknown) => (e instanceof Error && e.message ? e.message : t('common.error'));

let timer: ReturnType<typeof setTimeout> | null = null;
let handlers: Pick<OpenCloseArgs, 'close' | 'onClosed' | 'onPaid'> | null = null;
let inFlight: Promise<Closed | null> | null = null;

function clearTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

const EMPTY = {
  bill: null,
  shop: null,
  phase: null,
  result: null,
  error: null,
  endsAt: null,
  paying: null,
  paidMode: null,
  shownPaise: null,
} as const;

const totalOf = (bill: OpenBill) => bill.lines.reduce((s, l) => s + l.amount_paise, 0);

/** The server closed the bill at another total than the one shown or said. */
export function closedAtNewTotal(s: Pick<CloseFlowState, 'result' | 'shownPaise'>): boolean {
  return s.result !== null && s.shownPaise !== null && s.result.total_paise !== s.shownPaise;
}

export const useCloseFlow = create<CloseFlowState>((set, get) => ({
  ...EMPTY,

  open(args) {
    clearTimer();
    inFlight = null;
    handlers = { close: args.close, onClosed: args.onClosed, onPaid: args.onPaid };
    const bill = { ...args.bill, lines: args.bill.lines.map((l) => ({ ...l })) };
    const shownPaise = totalOf(bill);
    if (args.voice) {
      const ms = args.countdownMs ?? VOICE_CLOSE_UNDO_MS;
      set({ ...EMPTY, bill, shop: args.shop, shownPaise, phase: 'countdown', endsAt: Date.now() + ms });
      timer = setTimeout(() => {
        timer = null;
        void get().confirm();
      }, ms);
    } else {
      set({ ...EMPTY, bill, shop: args.shop, shownPaise, phase: 'review' });
    }
  },

  refreshBill(bill) {
    const { bill: open, phase } = get();
    if (open?.client_bill_id !== bill.client_bill_id || (phase !== 'review' && phase !== 'countdown')) return;
    set({ bill: { ...bill, lines: bill.lines.map((l) => ({ ...l })) }, ...(phase === 'review' ? { shownPaise: totalOf(bill) } : {}) });
  },

  confirm() {
    if (inFlight) return inFlight;
    const { phase } = get();
    if (!handlers || (phase !== 'review' && phase !== 'countdown')) return Promise.resolve(get().result);
    clearTimer();
    const h = handlers;
    set({ phase: 'closing', error: null, endsAt: null });
    inFlight = (async () => {
      const closing = h.close();
      try {
        const r = await withTimeout(closing, t('close.timeout'));
        if (handlers !== h) return r; // sheet was replaced meanwhile
        set({ result: r, phase: 'closed' });
        h.onClosed?.(r);
        return r;
      } catch (e) {
        if (handlers === h) set({ phase: 'review', error: errMsg(e) });
        if (e instanceof RpcTimeout) {
          // The slow close may still land (and remove the bill from the store): show it as closed
          // then, instead of leaving a Retry that can only fail with "Bill N is not open".
          closing.then(
            (r) => {
              if (handlers !== h || get().phase !== 'review' || inFlight) return;
              set({ result: r, phase: 'closed', error: null });
              h.onClosed?.(r);
            },
            () => undefined,
          );
        }
        return null;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  },

  undo() {
    if (get().phase !== 'countdown') return false;
    clearTimer();
    handlers = null;
    set({ ...EMPTY });
    return true;
  },

  async pay(mode) {
    const s = get();
    if (!s.bill || s.phase === null) throw new Error(t('close.noneWaiting'));
    if (s.paying) throw new Error(t('close.paying'));
    if (s.phase === 'paid' && s.paidMode === 'credit') throw new Error(t('pay.onCredit', { n: s.bill.bill_no }));
    if (s.phase === 'paid') throw new Error(t('close.alreadyPaid', { n: s.bill.bill_no, mode: (s.paidMode ?? '').toUpperCase() }));
    const result = s.result ?? (await get().confirm());
    if (!result) throw new Error(get().error ?? t('close.failed', { n: s.bill.bill_no }));
    const h = handlers;
    set({ paying: mode });
    try {
      await withTimeout(markBillPaid({ p_bill_id: result.bill_id, p_mode: mode }), t('close.payTimeout'));
      set({ paying: null, paidMode: mode, phase: 'paid' });
      h?.onPaid?.(mode, result);
      clearTimer();
      const bill = get().bill;
      timer = setTimeout(() => {
        timer = null;
        if (get().bill === bill && get().phase === 'paid') get().dismiss();
      }, PAID_LINGER_MS);
    } catch (e) {
      set({ paying: null });
      throw new Error(errMsg(e));
    }
  },

  dismiss() {
    // A closed bill stays closed; dismissing during the countdown means "not now" (= undo).
    clearTimer();
    handlers = null;
    inFlight = null;
    set({ ...EMPTY });
  },
}));

/** The bill whose sheet is open and still unpaid (voice "cash" / "UPI" applies to it). */
export function billAwaitingPayment(): BillNo | null {
  const s = useCloseFlow.getState();
  if (!s.bill || s.phase === null || s.phase === 'paid') return null;
  return s.bill.bill_no;
}
