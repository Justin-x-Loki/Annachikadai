// Owner voice loop state, shared by the talk dock (app/owner/_layout.tsx) and every owner tab.
// The dock sends audio / text here; the counter reads the feedback line, clarifications and Undo.
// Effects are wired to the real stores and RPCs in `liveDeps`; the step logic is voiceActions.ts.
import type { Intent } from '@shared/contracts/intents.ts';
import type { Language, Uuid } from '@shared/contracts/types.ts';
import type { VoiceRequest, VoiceResponse } from '@shared/contracts/voice.ts';
import { create } from 'zustand';

import { markOrderReady } from '@/lib/db.ts';
import { getUiLanguage, t } from '@/lib/i18n.ts';
import { invokeVoice, invokeVoiceAudio, ttsLanguage, type VoiceCallError } from '@/lib/voice.ts';
import { useSession } from '@/session/store.ts';
import { hideToast, showToast } from '@/ui/Toast';
import { createTts } from '@/voice/tts';
import type { Tts } from '@/voice/types.ts';

import { billTotalPaise, openBillNos, type BillsState, type CatalogueIndex } from './applyIntents.ts';
import { useBillStore } from './billStore.ts';
import { useBriefingStore } from './briefingStore.ts';
import { useOwnerCatalogue } from './catalogueStore.ts';
import { billAwaitingPayment, useCloseFlow, VOICE_CLOSE_UNDO_MS } from './closeFlow.ts';
import { pickupOrderToBill } from './pickup.ts';
import { localizeError } from './errors.ts';
import { withTimeout } from './rpcTimeout.ts';
import { receiveStock, removeStock } from './stock.ts';
import { cleanName, summariseIntents } from './transcript.ts';
import {
  clarificationChoice,
  runIntents,
  runSteps,
  type Clarification,
  type OwnerVoiceDeps,
  type StockLine,
  type UndoAction,
  type VoiceOutcome,
} from './voiceActions.ts';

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
  /** A stock receipt was picked without a number: ask how many. */
  qtyPrompt: { shop_product_id: Uuid; label: string } | null;
  sendText(text: string): Promise<void>;
  sendAudio(wav: Blob): Promise<void>;
  pickChip(index: number, choiceId: Uuid): Promise<void>;
  pickQty(qty: number): Promise<void>;
  runUndo(): Promise<void>;
  /** Talk button went down: stop every voice that is speaking. */
  silence(): void;
  clear(): void;
}

// ---- wiring that is set by the owner layout ------------------------------------------------

type Levels = Readonly<Record<Uuid, { stock: number }>>;
let levels: Levels = {};
/** Owner screens the voice loop (and the integration step) can switch to. */
export type OwnerRoute = 'counter' | 'orders' | 'stock' | 'settings';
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

let replyLang: Language = 'en';
let seq = 0;

// ---- effects -------------------------------------------------------------------------------

const snap = (): BillsState => {
  const s = useBillStore.getState();
  return { bills: s.bills, active: s.active };
};

export function liveDeps(index: CatalogueIndex): OwnerVoiceDeps {
  return {
    catalogue: index,
    applyBills(intents) {
      const s = useBillStore.getState();
      const before = s.history[s.history.length - 1];
      const r = s.applyIntents(intents, index);
      const after = useBillStore.getState().history;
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
      await useCloseFlow.getState().pay(mode);
    },
    receive: (id, qty) => withTimeout(receiveStock(id, qty, 'Stock received (voice)')),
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
  };
}

export function ownerVoiceRequest(): Omit<VoiceRequest, 'audio_base64' | 'audio_mime' | 'text'> {
  const s = useBillStore.getState();
  const open = openBillNos(s);
  return {
    mode: 'owner',
    shop_id: useSession.getState().shop?.id ?? '',
    context: {
      active_bill: s.active,
      open_bills: open,
      bill_lines: open.map((n) => ({
        bill_no: n,
        lines: (s.bills[n]?.lines ?? []).map((l) => ({ shop_product_id: l.shop_product_id, name: l.name, qty: l.qty })),
      })),
    },
  };
}

/** `client`: text built on this device, spoken in the owner's UI language; otherwise the server echo,
 *  spoken in the language it was written in. */
function say(text: string | null, client: boolean) {
  if (!text) return;
  getTts()?.speak(text, client ? getUiLanguage() : replyLang);
}

/** A failed voice round trip, in the UI language. Timeouts and network failures get a translated
 *  line; a server or database message passes through. */
export function voiceErrorText(e: unknown): string {
  const code = e instanceof Error && e.name === 'VoiceCallError' ? (e as VoiceCallError).code : null;
  if (code === 'timeout') return t('voice.timeout');
  if (code === 'network') return t('voice.failed');
  const msg = e instanceof Error ? e.message : '';
  return msg ? localizeError(msg) : t('voice.failed');
}

// ---- store ---------------------------------------------------------------------------------

export const useOwnerVoice = create<OwnerVoiceState>((set, get) => {
  const show = (o: VoiceOutcome, opts: { keepClarifications?: boolean } = {}) => {
    set({
      feedback: o.text ? { text: o.text, kind: o.kind, key: ++seq } : get().feedback,
      stock: o.stock,
      ...(opts.keepClarifications ? {} : { clarifications: o.clarifications }),
      undo: o.undo ?? (o.kind === 'error' ? get().undo : null),
    });
    say(o.speak, o.speakEnglish);
    if (o.goTo) navigate?.(o.goTo);
  };

  const handle = async (resp: VoiceResponse, index: CatalogueIndex) => {
    replyLang = ttsLanguage(resp.language);
    const before = snap();
    const outcome = await runIntents(resp, liveDeps(index));
    set({ heard: { summary: summariseIntents(resp.intents, index, before, snap()), raw: resp.transcript }, qtyPrompt: null });
    show(outcome);
  };

  const run = async (call: () => Promise<VoiceResponse>) => {
    const shopId = useSession.getState().shop?.id;
    if (!shopId || get().busy) return;
    set({ busy: true });
    try {
      const [resp, index] = await Promise.all([call(), withTimeout(useOwnerCatalogue.getState().ready)]);
      await handle(resp, index);
    } catch (e) {
      const text = voiceErrorText(e);
      set({ feedback: { text, kind: 'error', key: ++seq } });
      say(text, true);
    } finally {
      set({ busy: false });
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

    sendText: (text) => run(() => invokeVoice({ ...ownerVoiceRequest(), text })),
    sendAudio: (wav) => run(() => invokeVoiceAudio(wav, ownerVoiceRequest())),

    async pickChip(i, choiceId) {
      const c = get().clarifications[i];
      if (!c) return;
      const index = useOwnerCatalogue.getState().index;
      const choice = clarificationChoice(c, choiceId, { catalogue: index });
      if (!choice) return;
      const rest = get().clarifications.filter((_, j) => j !== i);
      if ('needQty' in choice) {
        const item = index.get(choice.needQty);
        set({ clarifications: rest, qtyPrompt: { shop_product_id: choice.needQty, label: item ? cleanName(item.name) : t('voice.item') } });
        const text = t('voice.howManyCame', { name: item ? cleanName(item.name) : '' }).replace(/\s+/g, ' ').trim();
        set({ feedback: { text, kind: 'ask', key: ++seq } });
        say(text, true);
        return;
      }
      set({ clarifications: rest });
      const outcome = await runSteps(choice.steps, liveDeps(index), null);
      // Bill edits from a chip are quiet (the line appears); stock answers and receipts are read out.
      const quiet = choice.steps.every((s) => s.kind === 'bills') && outcome.kind === 'ok';
      show({ ...outcome, speak: quiet ? null : outcome.speak, clarifications: rest }, { keepClarifications: true });
    },

    async pickQty(qty) {
      const p = get().qtyPrompt;
      if (!p || !(qty > 0)) return;
      set({ qtyPrompt: null });
      const index = useOwnerCatalogue.getState().index;
      const outcome = await runSteps([{ kind: 'receive', items: [{ shop_product_id: p.shop_product_id, qty }] }], liveDeps(index), null);
      show(outcome, { keepClarifications: true });
    },

    async runUndo() {
      const u = get().undo;
      if (!u) return;
      set({ undo: null });
      try {
        await u.run();
        set({ feedback: { text: t('voice.undone'), kind: 'ok', key: ++seq }, stock: [] });
      } catch (e) {
        set({ feedback: { text: t('voice.undoFailed', { error: (e as Error).message }), kind: 'error', key: ++seq } });
      }
    },

    silence() {
      getTts()?.cancel();
      useBriefingStore.getState().stop();
    },

    clear() {
      set({ heard: null, feedback: null, stock: [], clarifications: [], undo: null, qtyPrompt: null });
    },
  };
});

/** Bill edits the counter makes by tap (badge, search add) go through the same reducer. */
export function applyTapIntents(intents: readonly Intent[]): void {
  const index = useOwnerCatalogue.getState().index;
  const r = liveDeps(index).applyBills(intents);
  if (r.changed) useOwnerVoice.setState({ undo: { label: t('common.undo'), run: () => useBillStore.getState().undo() } });
}
