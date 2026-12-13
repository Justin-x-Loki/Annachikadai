// Owner voice loop state, shared by the talk dock (app/owner/_layout.tsx) and every owner tab.
// The dock sends audio / text here; the counter reads the feedback line, clarifications and Undo.
// Effects are wired to the real stores and RPCs in `liveDeps`; the step logic is voiceActions.ts.
import type { Intent } from '@shared/contracts/intents.ts';
import type { BillNo, Language, Uuid } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';
import type { DatedStock } from '@shared/stock.ts';
import type { NewItemCardValues, VoiceRequest, VoiceResponse } from '@shared/contracts/voice.ts';
import { create } from 'zustand';

import { createProduct, getExpiring, markOrderReady, setExpiry, setPrice, setProductGtin, type NewProductInput } from '@/lib/db.ts';
import { voiceCallErrorText } from '@/lib/errorText.ts';
import { getUiLanguage, t } from '@/lib/i18n.ts';
import { invokeVoice, invokeVoiceAudio, ttsLanguage } from '@/lib/voice.ts';
import { useSession } from '@/session/store.ts';
import { hideToast, showToast } from '@/ui/Toast';
import { withAttachedImage } from '@/voice/imageAttachment';
import { createTts } from '@/voice/tts';
import type { Tts } from '@/voice/types.ts';

import { billTotalPaise, missingItems, openBillNos, type BillsState, type CatalogueIndex } from './applyIntents.ts';
import { useBillStore } from './billStore.ts';
import { useBriefingStore } from './briefingStore.ts';
import { useOwnerCatalogue } from './catalogueStore.ts';
import { billAwaitingPayment, closedAtNewTotal, useCloseFlow, VOICE_CLOSE_UNDO_MS } from './closeFlow.ts';
import { pickupOrderToBill } from './pickup.ts';
import { localizeError } from './errors.ts';
import { RpcTimeout, withTimeout } from './rpcTimeout.ts';
import { istToday } from './expiry.ts';
import { useOwnerUi } from './ownerUi.ts';
import { handleSupplyReply, supplyPending } from './supplyVoice.ts';
import { draftToInput, EMPTY_DRAFT, parsePack, type ProductDraft } from './productDraft.ts';
import { createdText, matchedText } from './scanText.ts';
import { formatStock, receiveStock, removeStock } from './stock.ts';
import { cleanName, summariseIntents } from './transcript.ts';
import {
  applyPrice,
  clarificationChoice,
  dropOutOfStock,
  lastActionOf,
  mergeProposal,
  newItemQuestion,
  newItemReadyText,
  nextNewItemField,
  runIntents,
  runSteps,
  scanQtyQuestion,
  scanSafeIntents,
  yesNo,
  type Clarification,
  type NewItemField,
  type OwnerVoiceDeps,
  type PriceConfirm,
  type ProductProposal,
  type StockLine,
  type UndoAction,
  type VoiceOutcome,
} from './voiceActions.ts';

/** Client cap on a voice round trip that carries a photo (vision model + STT, voice hand-off §7). */
export const VOICE_IMAGE_TIMEOUT_MS = 18_000;
/** Same as src/lib/voice.ts VOICE_TIMEOUT_MS (kept here so tests that mock that module still work). */
const VOICE_PLAIN_TIMEOUT_MS = 10_000;

export type LastAction = NonNullable<VoiceRequest['context']>['last_action'];

export interface Feedback {
  text: string;
  kind: VoiceOutcome['kind'];
  /** Changes on every update so the line re-animates even when the text repeats. */
  key: number;
}

export interface OwnerVoiceState {
  busy: boolean;
  /** `summary` is the cleaned line built from the intents; `raw` is what speech-to-text wrote. */
  heard: { summary: string | null; raw: string } | null;
  feedback: Feedback | null;
  stock: StockLine[];
  clarifications: Clarification[];
  undo: UndoAction | null;
  /** A stock receipt was picked without a number: ask how many (with the heard expiry, if any).
   *  `gtin`: a barcode the camera saw, saved on the item once the receipt is written. */
  qtyPrompt: { shop_product_id: Uuid; label: string; expiry?: string | null; gtin?: string; bill?: { bill_no?: BillNo } } | null;
  /** The photo picked an item that has no barcode while the camera saw one: one tap saves it. */
  learnBarcode: { shop_product_id: Uuid; name: string; gtin: string } | null;
  /** add_product waiting on the confirm card. `key` changes when the draft is refilled by voice. */
  proposal: (ProductProposal & { key: number }) | null;
  /** A rate picked by price, waiting for one tap / "seri". */
  priceConfirm: PriceConfirm | null;
  /** Scan UX: the scan sheet's own result line ("Matched: X, +10. Stock 34." / "New item added: …"),
   *  shown there instead of the echo; null when the last outcome was not a receipt / new item. */
  scanResult: string | null;
  /** The request in flight carries a photo ("Reading the pack…"). */
  readingImage: boolean;
  /** What the previous command did (sent as context.last_action). */
  lastAction: LastAction | null;
  /** Every finished voice round trip: `ok` false when it ended in an error (hands-free counts these). */
  lastRun: { n: number; ok: boolean; text: string } | null;
  sendText(text: string): Promise<void>;
  sendAudio(wav: Blob): Promise<void>;
  /** The confirm card's edits, so a spoken "seri" confirms what is on screen. */
  editProposal(draft: ProductDraft): void;
  confirmProduct(input?: NewProductInput): Promise<void>;
  cancelProduct(): void;
  /** "Or did you mean" chip: receive into that existing item instead. */
  pickAlternative(shopProductId: Uuid): Promise<void>;
  answerPrice(yes: boolean): Promise<void>;
  pickChip(index: number, choiceId: Uuid): Promise<void>;
  pickQty(qty: number): Promise<void>;
  /** Barcode chip of a known item tapped: ask "How many came in?" (no speech needed). */
  askQty(shopProductId: Uuid): void;
  /** Scan to bill: the bill-target sheet's chip tapped: add 1 of the scanned item to the active bill
   *  (with Undo). Only the item the barcode in view names. */
  addScannedToBill(shopProductId: Uuid, gtin: string): Promise<void>;
  /** Save the barcode offered in learnBarcode (set_product_gtin). */
  saveBarcode(): Promise<void>;
  /** Scan UX: the "not linked" barcode chip tapped: the new-item card, empty, with this barcode. */
  proposeBarcodeItem(gtin: string): void;
  runUndo(): Promise<void>;
  /** Talk button went down: stop every voice that is speaking. */
  silence(): void;
  clear(): void;
}

// ---- wiring that is set by the owner layout ------------------------------------------------

type Levels = Readonly<Record<Uuid, DatedStock>>;
let levels: Levels = {};
/** Owner screens the voice loop (and the integration step) can switch to. */
export type OwnerRoute = 'counter' | 'orders' | 'stock' | 'bills' | 'supply' | 'settings';
let navigate: ((to: OwnerRoute) => void) | null = null;

/** The layout passes Realtime stock levels so a chip "how much is left" answer is live. */
export function setOwnerStockLevels(next: Levels): void {
  levels = next;
}
export function setOwnerNavigator(fn: ((to: OwnerRoute) => void) | null): void {
  navigate = fn;
}
/** Switch the owner to a screen (no-op until the owner layout has mounted). */
export function navigateOwner(to: OwnerRoute): void {
  navigate?.(to);
}

let tts: Tts | null | undefined;
function getTts(): Tts | null {
  if (tts === undefined) {
    try {
      tts = createTts();
    } catch {
      tts = null;
    }
  }
  return tts;
}

let barcodeSource: (() => string | null) | null = null;
/** The camera sheet sets this while it is open: the barcode it currently sees rides along with
 *  every voice request (typed, held or hands-free); null when none / the camera is closed. */
export function setOwnerBarcodeSource(fn: (() => string | null) | null): void {
  barcodeSource = fn;
  if (!fn) useOwnerVoice.setState({ learnBarcode: null });
}

let replyLang: Language = 'en';
/** create_product in flight (confirmProduct). */
let confirming = false;
let seq = 0;
let runSeq = 0;

// ---- effects -------------------------------------------------------------------------------

const snap = (): BillsState => {
  const s = useBillStore.getState();
  return { bills: s.bills, active: s.active };
};

/** A spoken payment is closing the bill: its own reply says the new total (one line, not two). */
let payingByVoice = false;
let totalSaidFor: string | null = null;
/** The new total of the bill just closed, once per bill, when it is not the one shown or said. */
function newTotalText(): string | null {
  const s = useCloseFlow.getState();
  if (!closedAtNewTotal(s) || !s.result || totalSaidFor === s.result.bill_id) return null;
  totalSaidFor = s.result.bill_id;
  return t('close.newTotal', { n: s.result.bill_no, total: formatINR(s.result.total_paise) });
}

export function liveDeps(index: CatalogueIndex): OwnerVoiceDeps {
  return {
    catalogue: index,
    applyBills(intents) {
      const s = useBillStore.getState();
      const before = s.history[s.history.length - 1];
      const r = s.applyIntents(intents, index);
      const after = useBillStore.getState().history;
      // "Surf rate 62, rendu Surf, bill close" in one sentence: `index` is from before the new rate.
      useBillStore.getState().reprice(useOwnerCatalogue.getState().index);
      return { ...r, changed: after[after.length - 1] !== before };
    },
    undoBills: () => useBillStore.getState().undo(),
    markOrderReady: (code) => withTimeout(markOrderReady({ p_order_code: code })),
    pickup: (code) => withTimeout(pickupOrderToBill(code)),
    startClose(billNo) {
      const bill = useBillStore.getState().bills[billNo];
      const shop = useSession.getState().shop;
      if (!bill || bill.lines.length === 0 || !shop) return null;
      useCloseFlow.getState().open({
        bill,
        shop: { id: shop.id, name: shop.name, upi_vpa: shop.upi_vpa },
        close: () => useBillStore.getState().closeBill(billNo),
        voice: true,
      });
      showToast(t('voice.closingToast', { n: billNo }), 'info', {
        durationMs: VOICE_CLOSE_UNDO_MS,
        placement: 'top',
        action: {
          label: t('common.undo'),
          onPress: () => {
            if (!useCloseFlow.getState().undo()) return;
            useOwnerVoice.setState({ undo: null, feedback: { text: t('voice.stillOpen', { n: billNo }), kind: 'ok', key: ++seq } });
          },
        },
      });
      navigate?.('counter');
      return { billNo, totalPaise: billTotalPaise(bill) };
    },
    undoClose() {
      const undone = useCloseFlow.getState().undo();
      if (undone) hideToast();
      return undone;
    },
    awaitingPayment() {
      const n = billAwaitingPayment();
      return n === null ? null : { billNo: n };
    },
    async pay(mode) {
      hideToast(); // the close Undo toast no longer applies
      payingByVoice = true;
      try {
        await useCloseFlow.getState().pay(mode);
      } finally {
        payingByVoice = false;
      }
    },
    dueTotal() {
      const n = billAwaitingPayment();
      const s = useCloseFlow.getState();
      if (n === null || !s.bill) return null;
      return { billNo: n, totalPaise: s.result?.total_paise ?? s.bill.lines.reduce((sum, l) => sum + l.amount_paise, 0) };
    },
    newTotal: newTotalText,
    receive: (id, qty, expiresOn) => withTimeout(receiveStock(id, qty, 'Stock received (voice)', expiresOn)),
    unreceive: (id, qty) => withTimeout(removeStock(id, qty, 'Undo voice stock receipt')),
    briefing(action) {
      const b = useBriefingStore.getState();
      if (action === 'stop') {
        b.stop();
        return;
      }
      const shopId = useSession.getState().shop?.id ?? null;
      if (!b.shopId && shopId) useBriefingStore.setState({ shopId });
      void useBriefingStore.getState().play();
    },
    stockOf(id) {
      const live = levels[id]?.stock;
      if (typeof live === 'number') return live;
      return index.get(id)?.stock ?? null;
    },
    datedStockOf: (id) => levels[id] ?? index.get(id) ?? null,
    async setPrice(id, price) {
      const r = await withTimeout(setPrice({ p_shop_product_id: id, p_price_paise: price }));
      useOwnerCatalogue.getState().priceChanged(id, r.price_paise);
      return r;
    },
    lastItem() {
      const items = useOwnerVoice.getState().lastAction?.items ?? [];
      return items.length === 1 ? items[0]! : null;
    },
    lastActionType: () => useOwnerVoice.getState().lastAction?.type ?? null,
    restoreExpiry: (id, expiresOn) => withTimeout(setExpiry({ p_shop_product_id: id, p_expires_on: expiresOn })),
    pendingProduct: () => useOwnerVoice.getState().proposal?.draft.name ?? null,
    getExpiring: () => withTimeout(getExpiring(7)),
  };
}

type ScanPending = NonNullable<NonNullable<VoiceRequest['context']>['pending']>;

/** Scan follow-up: the question on screen in the scan sheet, so a spoken answer finishes it
 *  ("twenty five", "the first one", "Britannia Milk Bikis"). Null when nothing is asked. */
export function scanPending(): ScanPending | null {
  const v = useOwnerVoice.getState();
  const p = v.qtyPrompt;
  const c = v.clarifications.find((x) => x.then === 'receive_stock' && x.options.length > 0);
  const bill = useOwnerUi.getState().scanTarget === 'bill';
  const out: ScanPending = {
    ...(p
      ? {
          qty_for: {
            shop_product_id: p.shop_product_id,
            ...(p.gtin ? { gtin: p.gtin } : {}),
            ...(p.expiry ? { expiry: p.expiry } : {}),
            ...(p.bill?.bill_no ? { bill_no: p.bill.bill_no } : {}),
          },
        }
      : {}),
    ...(c && !bill
      ? {
          which: {
            options: c.options.slice(0, 5).map((o) => o.shop_product_id),
            ...(c.qty !== undefined && c.qty > 0 ? { qty: c.qty } : {}),
            ...(c.gtin ? { gtin: c.gtin } : {}),
            ...(c.expiry ? { expiry: c.expiry } : {}),
          },
        }
      : {}),
  };
  return out.qty_for || out.which ? out : null;
}

/** Voice new item: the open card's CURRENT values (typed edits included), sent as
 *  context.new_item.values so one sentence can fill several fields of THAT card (same barcode).
 *  Null when no card is open. A typed pack is sent only with its unit ("100 g"): a bare "100" is
 *  never guessed to be pcs. */
export function cardValues(): NewItemCardValues | null {
  const p = useOwnerVoice.getState().proposal;
  if (!p) return null;
  const d = p.draft;
  const rupees = (x: string): number | null => {
    const v = Number(x.trim().replace(/[₹,\s]/g, ''));
    return x.trim() && Number.isFinite(v) && v >= 0 ? Math.round(v * 100) : null;
  };
  const qty = d.qty.trim() ? Number(d.qty.trim().replace(',', '.')) : null;
  const pack = !d.is_loose && /[a-z]/i.test(d.pack) ? parsePack(d.pack) : null;
  return {
    ...(d.name.trim() ? { name: d.name.trim() } : {}),
    ...(d.brand.trim() ? { brand: d.brand.trim() } : {}),
    ...(pack ? { pack_size: pack.size, unit: pack.unit } : d.is_loose ? { unit: d.unit } : {}),
    ...(d.is_loose ? { is_loose: true } : {}),
    ...(rupees(d.rate) !== null ? { price_paise: rupees(d.rate) as number } : {}),
    ...(rupees(d.mrp) !== null ? { mrp_paise: rupees(d.mrp) as number } : {}),
    ...(qty !== null && Number.isFinite(qty) && qty >= 0 ? { qty } : {}),
    ...(d.expiry.trim() ? { expiry: d.expiry.trim() } : {}),
    ...(p.gtin ? { gtin: p.gtin } : {}),
  };
}

/** Scan to bill: the item a bill line may be added for: the one the barcode in view maps to in this
 *  app's catalogue, else the item of the "How many?" question when its own barcode maps to it. */
export function scanBillItemId(barcode: string | null | undefined, qtyFor: { shop_product_id: Uuid; gtin?: string } | null | undefined, index: CatalogueIndex): Uuid | null {
  const byCode = (g: string): Uuid | null => {
    for (const item of index.values()) if (item.gtin === g) return item.shop_product_id;
    return null;
  };
  if (barcode) {
    const id = byCode(barcode);
    if (id) return id;
  }
  if (qtyFor?.gtin && byCode(qtyFor.gtin) === qtyFor.shop_product_id) return qtyFor.shop_product_id;
  return null;
}

/** "Added to Bill 1: 10 × Parle-G. ₹412" after a bill-target add (the bill's new total). */
export function billResultText(state: BillsState, adds: readonly { shop_product_id: Uuid; qty: number }[], index: CatalogueIndex): string | null {
  const n = state.active;
  if (n === null || adds.length === 0) return null;
  const bill = state.bills[n];
  const total = formatINR(billTotalPaise(bill));
  return adds.map((a) => t('scan.resultBill', { n, qty: String(a.qty), name: cleanName(index.get(a.shop_product_id)?.name ?? ''), total })).join(' ');
}

export function ownerVoiceRequest(): Omit<VoiceRequest, 'audio_base64' | 'audio_mime' | 'text'> {
  const s = useBillStore.getState();
  const open = openBillNos(s);
  const last = useOwnerVoice.getState().lastAction;
  const barcode = barcodeSource?.() ?? null;
  // Scan-fix: the open "Scan item" sheet makes every request stock intake only (server scan mode).
  const scan = useOwnerUi.getState().scanOpen;
  // Distributor mode (0023): the Supply tab sends supply mode (order lines only, never a bill).
  const supply = !scan && useOwnerUi.getState().supplyOpen;
  const pending = scan ? scanPending() : supply ? supplyPending() : null;
  const ask = useOwnerVoice.getState().proposal?.ask;
  const values = cardValues();
  const changedAt = useOwnerCatalogue.getState().changedAt;
  return {
    ...(barcode ? { barcode } : {}),
    mode: 'owner',
    shop_id: useSession.getState().shop?.id ?? '',
    // Echo text and spoken replies follow the owner's chosen language, not the detected one.
    ui_language: getUiLanguage(),
    today: istToday(),
    context: {
      // Scan to bill: always sent with scan mode (also tells the server this app opens an empty
      // new-item card).
      ...(scan ? { mode: 'scan' as const, scan_target: useOwnerUi.getState().scanTarget } : {}),
      ...(supply ? { mode: 'supply' as const } : {}),
      ...(pending ? { pending } : {}),
      // Voice new item: this app opens an empty card at the counter; `ask` = the card's open question;
      // `values` = the open card as it is now (one sentence may fill several of its fields).
      ...(supply ? {} : { new_item: { card: true as const, ...(ask ? { ask } : {}), ...(values ? { values } : {}) } }),
      ...(changedAt !== null ? { catalogue_changed_at: changedAt } : {}),
      active_bill: s.active,
      open_bills: open,
      bill_lines: open.map((n) => ({
        bill_no: n,
        lines: (s.bills[n]?.lines ?? []).map((l) => ({ shop_product_id: l.shop_product_id, name: l.name, qty: l.qty })),
      })),
      ...(last ? { last_action: last } : {}),
    },
  };
}

/** `client`: text built on this device, spoken in the owner's UI language; otherwise the server echo,
 *  spoken in the language it was written in. */
function say(text: string | null, client: boolean) {
  if (!text) return;
  getTts()?.speak(text, client ? getUiLanguage() : replyLang);
}

/** A failed voice round trip, in the UI language: always one of our own lines. The server's text
 *  ("All models failed: …", "HTTP 429") goes to the console only. */
export function voiceErrorText(e: unknown): string {
  return e instanceof RpcTimeout ? localizeError(e.message) : voiceCallErrorText(e);
}

/** A failed save (create_product): the database's own sentence, or one of our lines. */
function saveErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : '';
  return msg ? localizeError(msg) : t('voice.failed');
}

/** Speak a client-built line in the owner's UI language (hands-free notices). */
export function sayInUiLanguage(text: string): void {
  say(text, true);
}

/** Same card name, ignoring case, spacing and punctuation ("Britannia 50-50" = "britannia 50 50"). */
const sameCardName = (a: string, b: string): boolean => {
  const k = (x: string) => x.toLowerCase().replace(/[^a-z0-9\u0900-\u0dff]+/g, ' ').trim();
  return k(a) === k(b);
};

/** "Updated: pack 100 g." for the fields an answer filled that the next spoken line does not say
 *  (a sentence that said more than the asked field). Null when there is nothing extra to say. */
function updatedText(prev: ProductDraft, said: ProductDraft, merged: ProductDraft, skip: ReadonlySet<string>): string | null {
  const paise = (r: string) => {
    const v = Number(r.replace(/[₹,\s]/g, ''));
    return Number.isFinite(v) ? formatINR(Math.round(v * 100)) : r;
  };
  const parts: string[] = [];
  const changed = (k: keyof ProductDraft) => typeof said[k] === 'string' && (said[k] as string).trim() !== '' && (said[k] as string).trim() !== String(prev[k] ?? '').trim();
  if (!skip.has('name') && changed('name')) parts.push(t('voice.cardName', { v: cleanName(merged.name.trim()) }));
  if (!skip.has('pack') && changed('pack')) parts.push(t('voice.cardPack', { v: merged.pack.trim() }));
  if (!skip.has('rate') && changed('rate')) parts.push(t('voice.cardRate', { v: paise(merged.rate) }));
  if (!skip.has('mrp') && changed('mrp')) parts.push(t('voice.cardMrp', { v: paise(merged.mrp) }));
  if (!skip.has('qty') && changed('qty')) parts.push(t('voice.cardQty', { v: `${merged.qty.trim()} ${merged.is_loose ? merged.unit : ''}`.trim() }));
  if (!skip.has('expiry') && changed('expiry')) parts.push(t('voice.cardExpiry', { v: merged.expiry.trim() }));
  return parts.length ? t('voice.newItemUpdated', { what: parts.join(', ') }) : null;
}

/**
 * Voice new item: a card from this reply asks for what is still missing (name, then quantity, then
 * price), and an answer for the open card is merged into it. An answer: the request carried the open
 * card (its question and / or its values) and the reply's card has no name, the same name, or the
 * card asked for its name. A different name is a new card ("new item Good Day"). A card that is
 * complete after an answer is read back ("Tiger: 20, ₹10 each. Say seri…"); a complete new card
 * keeps the server's echo. A sentence that filled more than the asked field ("Hundred grams pack
 * each cost rupees ten, totally ten quantity") first says what else it filled ("Updated: pack 100 g.").
 */
export function withNewItemAsk(o: VoiceOutcome, prev: ProductProposal | null, sentAsk: NewItemField | undefined, sentCard = sentAsk !== undefined): VoiceOutcome {
  if (!o.proposal || o.kind === 'error') return o;
  const name = o.proposal.draft.name.trim();
  const answer = Boolean(prev && sentCard && (sentAsk === 'name' || !name || sameCardName(name, prev.draft.name)));
  const proposal = mergeProposal(answer ? prev : null, o.proposal);
  const q = proposal.ask ? newItemQuestion(proposal.draft, proposal.ask) : answer ? newItemReadyText(proposal.draft) : null;
  if (!q) return { ...o, proposal };
  // What the next line already says: the asked field, the name (in every question), and qty / rate
  // (read back by the ready line).
  const skip = new Set<string>(['name', sentAsk === 'price' ? 'rate' : (sentAsk ?? ''), ...(proposal.ask ? [] : ['qty', 'rate'])]);
  const extra = answer && prev ? updatedText(prev.draft, o.proposal.draft, proposal.draft, skip) : null;
  // A photo read keeps its own line ("Is this …?") before the question.
  const text = proposal.source === 'image' && !answer ? [o.text, q].filter(Boolean).join(' ') : [extra, q].filter(Boolean).join(' ');
  return { ...o, proposal, text, kind: proposal.ask ? 'ask' : o.kind, speak: text, speakEnglish: true };
}

// ---- store ---------------------------------------------------------------------------------

export const useOwnerVoice = create<OwnerVoiceState>((set, get) => {
  const show = (o: VoiceOutcome, opts: { keepClarifications?: boolean; scanResult?: string | null } = {}) => {
    const prev = get().proposal;
    // Scan UX: in the scan sheet, say which case happened (matched an item / new item added).
    const scanResult = !useOwnerUi.getState().scanOpen
      ? null
      : opts.scanResult !== undefined
        ? opts.scanResult
        : o.kind === 'error'
          ? null
          : matchedText(o.stock.flatMap((l) => (l.received ? [l.received] : [])));
    // A card opened from the barcode chip keeps its barcode when speech refills it ("pudhu item …")
    // after the code went out of view.
    const proposal = o.proposal && !o.proposal.gtin && prev?.fromBarcode && prev.gtin ? { ...o.proposal, gtin: prev.gtin, fromBarcode: true } : o.proposal;
    set({
      scanResult,
      feedback: o.text ? { text: o.text, kind: o.kind, key: ++seq } : get().feedback,
      stock: o.stock,
      ...(opts.keepClarifications ? {} : { clarifications: o.clarifications }),
      undo: o.undo ?? (o.kind === 'error' ? get().undo : null),
      ...(proposal ? { proposal: { ...proposal, key: ++seq } } : {}),
      ...(o.priceConfirm ? { priceConfirm: o.priceConfirm } : {}),
      ...(o.fillPrice !== undefined && prev
        ? { proposal: { ...mergeProposal(prev, { ...prev, draft: { ...EMPTY_DRAFT, rate: String(o.fillPrice / 100) } }), key: ++seq } }
        : {}),
    });
    say(o.speak, o.speakEnglish);
    if (o.catalogueChanged) {
      void useOwnerCatalogue.getState().reload();
      useOwnerUi.getState().bumpCatalogue();
    }
    if (o.showExpiring) useOwnerUi.getState().requestStockFilter('expiring');
    if (o.goTo) navigate?.(o.goTo);
  };

  /** Nothing was done: an item the reply names is not in this app's list, even after a reload. */
  const itemMissing = () => {
    const text = t('voice.itemMissing');
    set({ feedback: { text, kind: 'error', key: ++seq } });
    say(text, true);
  };

  const finished = (ok: boolean, text: string) => set({ lastRun: { n: ++runSeq, ok, text } });

  /** set_product_gtin after the owner confirmed which item a barcode belongs to. A failure never
   *  undoes the receipt: it is only shown. */
  const teachBarcode = async (shopProductId: Uuid, gtin: string): Promise<boolean> => {
    const item = useOwnerCatalogue.getState().index.get(shopProductId);
    if (item?.gtin === gtin) return true;
    if (item?.gtin) return false; // it already has another barcode: never overwrite
    try {
      const r = await withTimeout(setProductGtin(shopProductId, gtin));
      void useOwnerCatalogue.getState().reload();
      showToast(t('scan.barcodeSaved', { name: cleanName(r.name) }), 'info');
      // The toast sits under the camera sheet: the sheet's result line says it too.
      const line = get().scanResult;
      if (useOwnerUi.getState().scanOpen && line && r.changed !== false) set({ scanResult: `${line} ${t('scan.resultBarcodeSaved')}` });
      return true;
    } catch (e) {
      showToast(t('scan.barcodeNotSaved', { error: localizeError((e as Error).message) }), 'error');
      return false;
    }
  };

  /** A pending confirm (new item / rate) answered with "seri" / "venda". True when handled. */
  const answerPending = async (said: string): Promise<boolean> => {
    if (!get().proposal && !get().priceConfirm) return false;
    const yn = yesNo(said);
    if (!yn) return false;
    const card = get().proposal;
    const missing = !get().priceConfirm && yn === 'yes' && card ? nextNewItemField(card.draft) : null;
    if (card && missing) {
      // "seri" before the card is complete: ask for what is missing instead of failing the save.
      const text = newItemQuestion(card.draft, missing);
      set({ proposal: { ...card, ask: missing }, feedback: { text, kind: 'ask', key: ++seq } });
      say(text, true);
    } else if (get().priceConfirm) await get().answerPrice(yn === 'yes');
    else if (yn === 'yes') await get().confirmProduct();
    else get().cancelProduct();
    return true;
  };

  const handle = async (raw: VoiceResponse, index: CatalogueIndex, scan: boolean, billItemId: Uuid | null, sentBarcode: string | null, sentAsk?: NewItemField, sentCard = false) => {
    replyLang = raw.reply_language ?? ttsLanguage(raw.language);
    // Distributor mode (0023): the Supply tab's reply only changes the supply draft.
    if (!scan && useOwnerUi.getState().supplyOpen) {
      const r = await handleSupplyReply(raw, index);
      set({ heard: { summary: null, raw: raw.transcript }, ...(r.text ? { feedback: { text: r.text, kind: r.kind, key: ++seq } } : {}) });
      say(r.text || null, !r.serverText);
      return r.ok;
    }
    // Scan-fix, defence in depth: while the camera sheet is open nothing may touch a bill, whatever
    // the server sent (an older deployed function has no scan mode). Scan to bill: the bill-target
    // sheet may add only the scanned item.
    const target = scan ? useOwnerUi.getState().scanTarget : 'stock';
    const guard = scan ? scanSafeIntents(raw.intents, { target, billItemId }) : null;
    const blocked = guard !== null && guard.blocked.length > 0;
    const resp: VoiceResponse = guard ? { ...raw, intents: guard.intents, ...(blocked ? { echo_text: '' } : {}) } : raw;
    if (await answerPending(resp.transcript)) {
      set({ heard: { summary: null, raw: resp.transcript } });
      return true;
    }
    // "seri" / "ok" / "haan" with nothing waiting (a bystander, the TV, a late answer): never turn
    // it into chips or items. The server reads such words as an unknown product and asks "which one?".
    if (yesNo(resp.transcript) === 'yes') {
      set({ heard: { summary: null, raw: resp.transcript } });
      return true;
    }
    const blockedText = target === 'bill' ? t('scan.billOnlyScanned') : t('scan.billBlocked');
    if (blocked && resp.intents.length === 0) {
      const text = blockedText;
      set({ heard: { summary: null, raw: resp.transcript }, feedback: { text, kind: 'ask', key: ++seq } });
      say(text, true);
      return true;
    }
    const before = snap();
    // The reply says "added", but this app would drop the line: do nothing and say so instead.
    if (missingItems(resp.intents, index, before).acts.length > 0) {
      set({ heard: { summary: null, raw: resp.transcript } });
      itemMissing();
      return false;
    }
    const ran = withNewItemAsk(await runIntents(resp, liveDeps(index)), get().proposal, sentAsk, sentCard);
    const outcome = blocked ? { ...ran, text: [ran.text, blockedText].filter(Boolean).join(' '), speak: [ran.speak, blockedText].filter(Boolean).join(' '), speakEnglish: true } : ran;
    const last = lastActionOf(resp.intents, index);
    // A photo-matched receipt of an item without a barcode, while the camera saw one: offer to save it.
    const offers = resp.intents.flatMap((i) => (i.type === 'receive_stock' ? i.items.filter((x) => x.gtin) : []));
    const offer = offers.length === 1 && outcome.kind !== 'error' ? offers[0]! : null;
    set({
      learnBarcode: offer?.gtin ? { shop_product_id: offer.shop_product_id, name: cleanName(index.get(offer.shop_product_id)?.name ?? ''), gtin: offer.gtin } : null,
      heard: { summary: summariseIntents(resp.intents, index, before, snap()), raw: resp.transcript },
      qtyPrompt: null,
      ...(last ? { lastAction: last } : {}),
      // A new receipt replaces a card that was not confirmed. A bill line or bill command said while
      // the card is open ("Bill 1, oru Parle-G", "Bill 1 close") is done as usual and the card stays.
      ...(last && !outcome.proposal && last.type === 'receive_stock' && outcome.fillPrice === undefined ? { proposal: null } : {}),
      ...(outcome.priceConfirm ? {} : { priceConfirm: null }),
    });
    const billAdds = target === 'bill' && outcome.kind !== 'error' ? resp.intents.flatMap((i) => (i.type === 'add_items' ? i.items : [])) : [];
    show(outcome, billAdds.length ? { scanResult: billResultText(snap(), billAdds, index) } : {});
    // "How many came in?" about one item in the scan sheet: its +1 / +5 / … chips right away.
    // Scan to bill: "How many?" for the scanned item: +1 / +2 / … chips that add to the bill.
    const q = scan ? scanQtyQuestion(resp.intents, target) : null;
    const qItem = q ? index.get(q.shop_product_id) : undefined;
    if (q && qItem) {
      const then = q.bill ? 'add_items' : 'receive_stock';
      // The bill prompt carries the item's own barcode, so a spoken "ten" after it is re-checked.
      const gtin = q.bill ? (qItem.gtin ?? sentBarcode ?? undefined) : q.gtin;
      set({
        qtyPrompt: { shop_product_id: q.shop_product_id, label: cleanName(qItem.name), ...(q.expiry ? { expiry: q.expiry } : {}), ...(gtin ? { gtin } : {}), ...(q.bill ? { bill: q.bill } : {}) },
        clarifications: get().clarifications.filter((c) => !(c.then === then && c.options.length === 1 && c.options[0]?.shop_product_id === q.shop_product_id)),
      });
    }
    return outcome.kind !== 'error';
  };

  const run = async (call: () => Promise<VoiceResponse>, opts: { image?: boolean; scan?: boolean; barcode?: string | null; qtyFor?: { shop_product_id: Uuid; gtin?: string }; ask?: NewItemField; card?: boolean } = {}) => {
    const shopId = useSession.getState().shop?.id;
    if (!shopId || get().busy) return;
    set({ busy: true, readingImage: opts.image === true, scanResult: null });
    try {
      const [resp, loaded] = await Promise.all([call(), withTimeout(useOwnerCatalogue.getState().ready)]);
      // An item added on another device, or a list that did not load: fetch it once before applying.
      const gone = missingItems(resp.intents, loaded, snap());
      const index = gone.acts.length + gone.asks.length > 0 ? await withTimeout(useOwnerCatalogue.getState().reload()) : loaded;
      const ok = await handle(resp, index, opts.scan === true || useOwnerUi.getState().scanOpen, scanBillItemId(opts.barcode, opts.qtyFor, index), opts.barcode ?? null, opts.ask, opts.card === true);
      finished(ok, get().feedback?.text ?? '');
    } catch (e) {
      const text = voiceErrorText(e);
      set({ feedback: { text, kind: 'error', key: ++seq } });
      say(text, true);
      finished(false, text);
    } finally {
      set({ busy: false, readingImage: false });
    }
  };

  return {
    busy: false,
    heard: null,
    feedback: null,
    stock: [],
    clarifications: [],
    undo: null,
    qtyPrompt: null,
    learnBarcode: null,
    proposal: null,
    priceConfirm: null,
    scanResult: null,
    readingImage: false,
    lastAction: null,
    lastRun: null,

    async sendText(text) {
      // "seri" / "venda" for a waiting card needs no server round trip.
      if (!get().busy && (await answerPending(text))) return;
      const body = withAttachedImage({ ...ownerVoiceRequest(), text });
      const image = 'image_base64' in body && !!body.image_base64;
      const scan = body.context?.mode === 'scan';
      return run(() => invokeVoice(body, image ? VOICE_IMAGE_TIMEOUT_MS : VOICE_PLAIN_TIMEOUT_MS), { image, scan, barcode: body.barcode ?? null, qtyFor: body.context?.pending?.qty_for, ask: body.context?.new_item?.ask, card: Boolean(body.context?.new_item?.values) });
    },
    sendAudio(wav) {
      const rest = withAttachedImage(ownerVoiceRequest());
      const image = 'image_base64' in rest && !!rest.image_base64;
      const scan = rest.context?.mode === 'scan';
      return run(() => (image ? invokeVoiceAudio(wav, rest, VOICE_IMAGE_TIMEOUT_MS) : invokeVoiceAudio(wav, rest)), { image, scan, barcode: rest.barcode ?? null, qtyFor: rest.context?.pending?.qty_for, ask: rest.context?.new_item?.ask, card: Boolean(rest.context?.new_item?.values) });
    },

    async pickChip(i, choiceId) {
      const c = get().clarifications[i];
      if (!c) return;
      let index = useOwnerCatalogue.getState().index;
      if (!index.has(choiceId)) index = await useOwnerCatalogue.getState().reload();
      const choice = clarificationChoice(c, choiceId, { catalogue: index });
      if (!choice) {
        itemMissing();
        return;
      }
      if ('askAgain' in choice) {
        // Unknown `then` (or a rate question without a rate): change nothing, ask again.
        const text = c.question.trim() || t('voice.failed');
        set({ feedback: { text, kind: 'ask', key: ++seq } });
        say(text, true);
        return;
      }
      const rest = get().clarifications.filter((_, j) => j !== i);
      if ('needQty' in choice) {
        const item = index.get(choice.needQty);
        set({
          clarifications: rest,
          qtyPrompt: { shop_product_id: choice.needQty, label: item ? cleanName(item.name) : t('voice.item'), ...(c.expiry ? { expiry: c.expiry } : {}), ...(c.gtin ? { gtin: c.gtin } : {}) },
        });
        const text = t('voice.howManyCame', { name: item ? cleanName(item.name) : '' }).replace(/\s+/g, ' ').trim();
        set({ feedback: { text, kind: 'ask', key: ++seq } });
        say(text, true);
        return;
      }
      set({ clarifications: rest });
      const outcome = await runSteps(choice.steps, liveDeps(index), null);
      const touched = choice.steps.flatMap((s) =>
        s.kind === 'receive' ? s.items.map((x) => x.shop_product_id) : s.kind === 'set_price' && s.intent.shop_product_id ? [s.intent.shop_product_id] : [],
      );
      if (touched.length === 1 && choice.steps[0]?.kind === 'receive') {
        set({ lastAction: { type: 'receive_stock', items: [{ shop_product_id: touched[0]!, name: cleanName(index.get(touched[0]!)?.name ?? '') }] } });
        // "Which item is it?" for a pack whose barcode the shop did not know: the pick teaches it.
        if (c.gtin && outcome.kind !== 'error') void teachBarcode(touched[0]!, c.gtin);
      }
      // Bill edits from a chip are quiet (the line appears); stock answers and receipts are read out.
      const quiet = choice.steps.every((s) => s.kind === 'bills') && outcome.kind === 'ok';
      show({ ...outcome, speak: quiet ? null : outcome.speak, clarifications: rest }, { keepClarifications: true });
    },

    async pickQty(qty) {
      const p = get().qtyPrompt;
      if (!p || !(qty > 0)) return;
      set({ qtyPrompt: null });
      const index = useOwnerCatalogue.getState().index;
      if (p.bill) {
        // Scan to bill: the chip adds to the bill the question was about (else the active bill).
        const item = index.get(p.shop_product_id);
        if (!item) return;
        const add: Intent = { type: 'add_items', ...(p.bill.bill_no ? { bill_no: p.bill.bill_no } : {}), items: [{ shop_product_id: p.shop_product_id, qty, unit: item.is_loose ? item.unit : 'pcs', spoken: p.label, confidence: 1 }] };
        const outcome = await runSteps([{ kind: 'bills', intents: [add] }], liveDeps(index), null);
        if (outcome.kind !== 'error') set({ lastAction: { type: 'add_items', items: [{ shop_product_id: p.shop_product_id, name: p.label }] } });
        show(outcome, { keepClarifications: true, scanResult: outcome.kind === 'error' ? null : billResultText(snap(), [{ shop_product_id: p.shop_product_id, qty }], index) });
        return;
      }
      const outcome = await runSteps(
        [{ kind: 'receive', items: [{ shop_product_id: p.shop_product_id, qty, ...(p.expiry ? { expiry: p.expiry } : {}) }] }],
        liveDeps(index),
        null,
      );
      // "onnu 50 rs" next refers to this receipt, not to whatever the previous command touched.
      if (outcome.kind !== 'error') {
        set({ lastAction: { type: 'receive_stock', items: [{ shop_product_id: p.shop_product_id, name: p.label }] } });
        if (p.gtin) void teachBarcode(p.shop_product_id, p.gtin);
      }
      show(outcome, { keepClarifications: true });
    },

    askQty(shopProductId) {
      const item = useOwnerCatalogue.getState().index.get(shopProductId);
      if (!item) return;
      const label = cleanName(item.name);
      set({ qtyPrompt: { shop_product_id: shopProductId, label }, clarifications: [] });
    },

    async addScannedToBill(shopProductId, gtin) {
      const index = useOwnerCatalogue.getState().index;
      const item = index.get(shopProductId);
      // Only the item this barcode maps to in the catalogue, and never while something is waiting.
      if (!item || item.gtin !== gtin || get().busy || get().proposal || get().priceConfirm) return;
      const add: Intent = { type: 'add_items', items: [{ shop_product_id: shopProductId, qty: 1, unit: item.is_loose ? item.unit : 'pcs', spoken: cleanName(item.name), confidence: 1 }] };
      set({ qtyPrompt: null, clarifications: [] });
      const outcome = await runSteps([{ kind: 'bills', intents: [add] }], liveDeps(index), null);
      if (outcome.kind !== 'error') set({ lastAction: { type: 'add_items', items: [{ shop_product_id: shopProductId, name: cleanName(item.name) }] } });
      show(outcome, { scanResult: outcome.kind === 'error' ? null : billResultText(snap(), [{ shop_product_id: shopProductId, qty: 1 }], index) });
    },

    async saveBarcode() {
      const l = get().learnBarcode;
      if (!l) return;
      set({ learnBarcode: null });
      await teachBarcode(l.shop_product_id, l.gtin);
    },

    proposeBarcodeItem(gtin) {
      if (get().proposal || get().priceConfirm || get().busy) return;
      set({
        // The card asks for its name first: the next sentence answers it (context.new_item.ask).
        proposal: { draft: { ...EMPTY_DRAFT }, alternatives: [], source: 'voice', gtin, fromBarcode: true, ask: 'name', key: ++seq },
        qtyPrompt: null,
        clarifications: [],
        learnBarcode: null,
        scanResult: null,
      });
    },

    editProposal(draft) {
      const p = get().proposal;
      if (!p) return;
      const next = { ...p, draft };
      const ask = nextNewItemField(draft);
      if (ask) next.ask = ask;
      else delete next.ask;
      set({ proposal: next });
    },

    async confirmProduct(input) {
      const p = get().proposal;
      // One create per card: a double tap, or a tap racing a spoken "seri", must not call
      // create_product twice (two calls can create the item twice with double the stock).
      if (!p || confirming) return;
      let args = input;
      if (!args) {
        const check = draftToInput(p.draft);
        if (!check.ok) {
          const text = t(check.error);
          set({ feedback: { text, kind: 'ask', key: ++seq } });
          say(text, true);
          return;
        }
        args = check.input;
      }
      confirming = true;
      // Called from inside a voice round trip ("seri") busy is already set: leave it to run().
      const wasBusy = get().busy;
      set({ busy: true });
      try {
        const withGtin = p.gtin ? { ...args, gtin: p.gtin } : args;
        let res;
        let gtinSent = Boolean(p.gtin);
        try {
          res = await withTimeout(createProduct(withGtin));
        } catch (e) {
          // The same-named product already has another barcode (or the code belongs elsewhere):
          // still add the item, just without learning this barcode.
          if (!p.gtin || !/barcode/i.test((e as Error).message ?? '')) throw e;
          showToast(t('scan.barcodeNotSaved', { error: localizeError((e as Error).message) }), 'error');
          gtinSent = false;
          res = await withTimeout(createProduct(args));
        }
        const name = cleanName(res.name);
        const qty = Number(res.stock);
        // Scan UX: the barcode went onto the item (new product, or a name match without one).
        const barcodeSaved = gtinSent && (res.gtin_saved === true || (res.gtin_saved === undefined && res.gtin === p.gtin));
        if (barcodeSaved) showToast(t('scan.barcodeSaved', { name }), 'info');
        set({
          proposal: null,
          lastAction: { type: 'add_product', items: [{ shop_product_id: res.shop_product_id, name }] },
        });
        void useOwnerCatalogue.getState().reload();
        useOwnerUi.getState().bumpCatalogue();
        // No delete RPC exists: Undo takes the opening stock back off (the item stays listed at 0).
        const undo: UndoAction | null =
          res.created && qty > 0
            ? { label: t('voice.undoProduct'), run: async () => void (await withTimeout(removeStock(res.shop_product_id, qty, 'Undo new item (voice)'))) }
            : null;
        show({
          text: res.created ? t('voice.productAdded', { name }) : t('voice.productExists', { name }),
          kind: 'ok',
          speak: res.created ? t('voice.productAdded', { name }) : t('voice.productExists', { name }),
          speakEnglish: true,
          clarifications: get().clarifications,
          stock: [],
          undo,
          goTo: null,
        }, { keepClarifications: true, scanResult: createdText(name, res.created, `${formatStock(qty)} ${res.is_loose ? res.unit : ''}`.trim(), barcodeSaved) });
        finished(true, '');
      } catch (e) {
        const text = saveErrorText(e);
        set({ feedback: { text, kind: 'error', key: ++seq } });
        say(text, true);
        finished(false, text);
      } finally {
        confirming = false;
        if (!wasBusy) set({ busy: false });
      }
    },

    cancelProduct() {
      if (!get().proposal) return;
      const text = t('voice.productCancelled');
      set({ proposal: null, feedback: { text, kind: 'ok', key: ++seq } });
      say(text, true);
    },

    async pickAlternative(id) {
      const p = get().proposal;
      if (!p) return;
      const qtyText = p.draft.qty.trim();
      const qty = qtyText ? Number(qtyText) : 1;
      set({ proposal: null });
      const index = useOwnerCatalogue.getState().index;
      const outcome = await runSteps(
        [{ kind: 'receive', items: [{ shop_product_id: id, qty: qty > 0 ? qty : 1, ...(p.draft.expiry ? { expiry: p.draft.expiry } : {}) }] }],
        liveDeps(index),
        null,
      );
      set({ lastAction: { type: 'receive_stock', items: [{ shop_product_id: id, name: cleanName(index.get(id)?.name ?? '') }] } });
      show(outcome, { keepClarifications: true });
      // "Did you mean X?" picked for a pack with an unknown barcode: X learns it.
      if (p.gtin && outcome.kind !== 'error') await teachBarcode(id, p.gtin);
    },

    async answerPrice(yes) {
      const pc = get().priceConfirm;
      if (!pc) return;
      set({ priceConfirm: null });
      if (!yes) {
        const text = t('voice.rateCancelled');
        set({ feedback: { text, kind: 'ok', key: ++seq } });
        say(text, true);
        return;
      }
      const index = useOwnerCatalogue.getState().index;
      const r = await applyPrice(liveDeps(index), pc.shop_product_id, pc.price_paise, pc.name);
      if ('error' in r) {
        set({ feedback: { text: r.error, kind: 'error', key: ++seq } });
        say(r.error, true);
        return;
      }
      const text = [r.said, r.warning].filter(Boolean).join(' ');
      show({ text, kind: 'ok', speak: text, speakEnglish: true, clarifications: get().clarifications, stock: [], undo: r.undo, goTo: null, catalogueChanged: true }, { keepClarifications: true });
    },

    async runUndo() {
      const u = get().undo;
      if (!u) return;
      set({ undo: null });
      try {
        await u.run();
        set({ feedback: { text: t('voice.undone'), kind: 'ok', key: ++seq }, stock: [] });
        if (u.label === t('voice.undoRate')) {
          void useOwnerCatalogue.getState().reload();
          useOwnerUi.getState().bumpCatalogue();
        }
      } catch (e) {
        set({ feedback: { text: t('voice.undoFailed', { error: localizeError((e as Error).message) }), kind: 'error', key: ++seq } });
      }
    },

    silence() {
      getTts()?.cancel();
      useBriefingStore.getState().stop();
    },

    clear() {
      set({ heard: null, feedback: null, stock: [], clarifications: [], undo: null, qtyPrompt: null, learnBarcode: null, proposal: null, priceConfirm: null, scanResult: null, lastAction: null });
    },
  };
});

// A rate changed on another device seconds before the close: the server's total wins, so say it.
useCloseFlow.subscribe((s, prev) => {
  if (!s.result || s.result === prev.result || payingByVoice) return;
  const text = newTotalText();
  if (!text) return;
  useOwnerVoice.setState({ feedback: { text, kind: 'ask', key: ++seq } });
  say(text, true);
});

/** Bill edits the counter makes by tap (badge, search add) go through the same reducer. */
export function applyTapIntents(intents: readonly Intent[]): void {
  const index = useOwnerCatalogue.getState().index;
  const deps = liveDeps(index);
  // Out-of-stock guard (same rule as voice): the line is not added, the feedback line says why.
  const guard = dropOutOfStock(intents, deps);
  if (guard.blocked.length > 0) {
    const text = guard.blocked.map((name) => t('voice.noStock', { name })).join(' ');
    useOwnerVoice.setState({ feedback: { text, kind: 'error', key: ++seq } });
  }
  if (guard.intents.length === 0) return;
  const r = deps.applyBills(guard.intents);
  if (r.changed) useOwnerVoice.setState({ undo: { label: t('common.undo'), run: () => useBillStore.getState().undo() } });
}
