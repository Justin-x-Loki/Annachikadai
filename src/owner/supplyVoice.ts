// Voice on the owner's Supply screen (distributor mode, 0023). The talk dock sends requests with
// context.mode 'supply'; the server reads every item as a quantity line (its deterministic scan
// segmentation, no model) and never sends bill intents. Here the reply becomes draft lines, a
// "which one?" / "how many?" question, or "send" (confirmed by a spoken yes or a tap).
import type { Intent, IntentOf } from '@shared/contracts/intents.ts';
import type { CatalogueItem, Uuid } from '@shared/contracts/types.ts';
import type { VoiceRequest, VoiceResponse } from '@shared/contracts/voice.ts';
import { formatINR } from '@shared/money.ts';
import { create } from 'zustand';

import { t } from '@/lib/i18n';

import type { CatalogueIndex } from './applyIntents.ts';
import { draftTotals, supplyErrorText, useSupplyDraft } from './supplyDraft.ts';
import { cleanName } from './transcript.ts';
import { yesNo } from './voiceActions.ts';

/** What the app applies from a supply-mode reply. Everything else is dropped (defence in depth). */
export const SUPPLY_SAFE = new Set<Intent['type']>(['receive_stock', 'add_items', 'ask_clarification', 'query_stock', 'close_bill']);

export interface SupplyAsk {
  question: string;
  options: { shop_product_id: Uuid; label: string }[];
  /** The number heard with the item, applied to the option picked. */
  qty?: number;
}

export interface SupplyPlan {
  adds: { item: CatalogueItem; qty: number }[];
  /** "Which one?" with several options. */
  ask: SupplyAsk | null;
  /** "How many?" about one item. */
  qtyFor: { shop_product_id: Uuid; label: string } | null;
  send: boolean;
  /** The reply answered a stock question: speak the server's echo. */
  stockAnswer: boolean;
  blocked: Intent['type'][];
}

/** Pure: a supply-mode reply as draft changes. Items this app does not know are skipped. */
export function planSupply(intents: readonly Intent[], index: CatalogueIndex): SupplyPlan {
  const plan: SupplyPlan = { adds: [], ask: null, qtyFor: null, send: false, stockAnswer: false, blocked: [] };
  for (const i of intents) {
    if (!SUPPLY_SAFE.has(i.type)) {
      plan.blocked.push(i.type);
      continue;
    }
    if (i.type === 'receive_stock' || i.type === 'add_items') {
      for (const x of i.items) {
        const item = index.get(x.shop_product_id);
        if (item && x.qty > 0) plan.adds.push({ item, qty: x.qty });
      }
    } else if (i.type === 'ask_clarification') {
      if (plan.ask || plan.qtyFor) continue;
      const c = i as IntentOf<'ask_clarification'>;
      const options = c.options.filter((o) => index.has(o.shop_product_id));
      if (options.length === 1 && c.qty === undefined) {
        plan.qtyFor = { shop_product_id: options[0]!.shop_product_id, label: cleanName(index.get(options[0]!.shop_product_id)!.name) };
      } else if (options.length > 0) {
        plan.ask = { question: c.question, options, ...(c.qty !== undefined ? { qty: c.qty } : {}) };
      } else {
        plan.ask = { question: c.question, options: [] };
      }
    } else if (i.type === 'close_bill') {
      plan.send = true;
    } else if (i.type === 'query_stock') {
      plan.stockAnswer = true;
    }
  }
  return plan;
}

/** "10 × Surf Excel 500 g, 5 × Maggi" */
export function addsText(adds: readonly { item: CatalogueItem; qty: number }[]): string {
  return adds.map((a) => `${a.qty} × ${cleanName(a.item.name)}`).join(', ');
}

/** Supply quantities offered after "How many?". */
export const SUPPLY_QTY_CHOICES = [1, 5, 10, 25, 50] as const;

// ---------------------------------------------------------------------------
// Store: the Supply screen's open question and its feedback line
// ---------------------------------------------------------------------------

export interface SupplyVoiceState {
  ask: SupplyAsk | null;
  qtyFor: { shop_product_id: Uuid; label: string } | null;
  /** Last line said / shown on the Supply screen. `key` changes on every update. */
  feedback: { text: string; kind: 'ok' | 'ask' | 'error'; key: number } | null;
  setFeedback(text: string, kind: 'ok' | 'ask' | 'error'): void;
  clearAsk(): void;
}

let seq = 0;

export const useSupplyVoice = create<SupplyVoiceState>((set) => ({
  ask: null,
  qtyFor: null,
  feedback: null,
  setFeedback: (text, kind) => set({ feedback: { text, kind, key: ++seq } }),
  clearAsk: () => set({ ask: null, qtyFor: null }),
}));

type Pending = NonNullable<NonNullable<VoiceRequest['context']>['pending']>;

/** The question on screen, so the next sentence ("ten", "the first one") answers it. */
export function supplyPending(): Pending | null {
  const { ask, qtyFor } = useSupplyVoice.getState();
  if (qtyFor) return { qty_for: { shop_product_id: qtyFor.shop_product_id } };
  if (ask && ask.options.length > 0) {
    return { which: { options: ask.options.slice(0, 5).map((o) => o.shop_product_id), ...(ask.qty ? { qty: ask.qty } : {}) } };
  }
  return null;
}

export interface SupplyReplyResult {
  ok: boolean;
  text: string;
  kind: 'ok' | 'ask' | 'error';
  /** Speak the text in the server's reply language (a stock answer), not built here. */
  serverText: boolean;
}

/** Sends the draft (button, or a spoken yes after "send"). Returns the line to show / say. */
export async function sendSupplyDraft(): Promise<SupplyReplyResult> {
  const d = useSupplyDraft.getState();
  try {
    const order = await d.send();
    void useSupplyDraft.getState().refreshMoney();
    const text = t('supply.sent', { ref: order.order_ref, name: d.distributor?.name ?? '' });
    useSupplyVoice.getState().clearAsk();
    useSupplyVoice.getState().setFeedback(text, 'ok');
    return { ok: true, text, kind: 'ok', serverText: false };
  } catch (e) {
    const text = t('supply.sendFailed', { error: supplyErrorText(e) });
    useSupplyVoice.getState().setFeedback(text, 'error');
    return { ok: false, text, kind: 'error', serverText: false };
  }
}

function addLines(adds: readonly { item: CatalogueItem; qty: number }[]): string[] {
  const parts: string[] = [];
  const r = useSupplyDraft.getState().add(adds);
  if (r.added.length) {
    const total = formatINR(draftTotals(useSupplyDraft.getState().lines).totalPaise);
    parts.push(t('supply.added', { items: addsText(adds.filter((a) => !r.notCarried.includes(a.item.name))), total }));
  }
  for (const name of r.notCarried) parts.push(t('supply.notCarriedVoice', { name: cleanName(name) }));
  return parts;
}

/** A supply-mode voice reply: changes the draft and returns the line to show and say. */
export async function handleSupplyReply(resp: VoiceResponse, index: CatalogueIndex): Promise<SupplyReplyResult> {
  const draft = useSupplyDraft.getState();
  const voice = useSupplyVoice.getState();
  const said = yesNo(resp.transcript);

  // "Send this order?" is waiting: yes sends, no keeps the draft.
  if (draft.confirming && said) {
    if (said === 'yes') return sendSupplyDraft();
    draft.setConfirming(false);
    const text = t('supply.voiceHint');
    voice.setFeedback(text, 'ok');
    return { ok: true, text, kind: 'ok', serverText: false };
  }
  if (said === 'yes') return { ok: true, text: '', kind: 'ok', serverText: false };
  if (draft.confirming) draft.setConfirming(false);

  const plan = planSupply(resp.intents, index);
  const parts: string[] = [];
  let kind: 'ok' | 'ask' = 'ok';
  const answered = plan.adds.some((a) => a.item.shop_product_id === voice.qtyFor?.shop_product_id || voice.ask?.options.some((o) => o.shop_product_id === a.item.shop_product_id));
  if (plan.adds.length) parts.push(...addLines(plan.adds));
  useSupplyVoice.setState({
    ask: plan.ask ?? (answered ? null : plan.adds.length ? null : voice.ask),
    qtyFor: plan.qtyFor ?? (answered ? null : plan.adds.length ? null : voice.qtyFor),
  });
  if (plan.qtyFor) {
    parts.push(t('supply.howMany', { name: plan.qtyFor.label }));
    kind = 'ask';
  } else if (plan.ask) {
    parts.push(plan.ask.question);
    kind = 'ask';
  }
  if (plan.send) {
    const lines = useSupplyDraft.getState().lines;
    if (lines.length === 0) {
      parts.push(t('supply.nothingToSend'));
    } else {
      useSupplyDraft.getState().setConfirming(true);
      parts.push(
        t('supply.confirmSend', {
          total: formatINR(draftTotals(lines).totalPaise),
          name: useSupplyDraft.getState().distributor?.name ?? '',
        }),
      );
      kind = 'ask';
    }
  }
  if (parts.length === 0 && plan.stockAnswer && resp.echo_text) {
    voice.setFeedback(resp.echo_text, 'ok');
    return { ok: true, text: resp.echo_text, kind: 'ok', serverText: true };
  }
  if (parts.length === 0) {
    const text = resp.echo_text || t('supply.voiceHint');
    voice.setFeedback(text, 'ask');
    return { ok: false, text, kind: 'ask', serverText: Boolean(resp.echo_text) };
  }
  const text = parts.join(' ');
  useSupplyVoice.getState().setFeedback(text, kind);
  return { ok: true, text, kind, serverText: false };
}

/** A "which one?" chip tapped. */
export function pickSupplyOption(shopProductId: Uuid, index: CatalogueIndex): SupplyReplyResult | null {
  const { ask } = useSupplyVoice.getState();
  const item = index.get(shopProductId);
  if (!item) return null;
  if (ask?.qty) {
    useSupplyVoice.setState({ ask: null });
    const text = addLines([{ item, qty: ask.qty }]).join(' ');
    useSupplyVoice.getState().setFeedback(text, 'ok');
    return { ok: true, text, kind: 'ok', serverText: false };
  }
  const label = cleanName(item.name);
  useSupplyVoice.setState({ ask: null, qtyFor: { shop_product_id: shopProductId, label } });
  const text = t('supply.howMany', { name: label });
  useSupplyVoice.getState().setFeedback(text, 'ask');
  return { ok: true, text, kind: 'ask', serverText: false };
}

/** A "How many?" chip tapped. */
export function pickSupplyQty(qty: number, index: CatalogueIndex): SupplyReplyResult | null {
  const { qtyFor } = useSupplyVoice.getState();
  const item = qtyFor ? index.get(qtyFor.shop_product_id) : undefined;
  if (!item || !(qty > 0)) return null;
  useSupplyVoice.setState({ qtyFor: null });
  const text = addLines([{ item, qty }]).join(' ');
  useSupplyVoice.getState().setFeedback(text, 'ok');
  return { ok: true, text, kind: 'ok', serverText: false };
}
