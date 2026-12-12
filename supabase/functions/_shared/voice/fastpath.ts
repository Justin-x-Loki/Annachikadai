// Deterministic fast path (round 3 audit §4.6): skip the LLM when the matcher alone is certain.
//
// Conditions, all required:
//  - owner mode (a customer's "Fortune oil irukka?" is a question, which only the LLM tells apart);
//  - at least one item segment, and EVERY item segment has a top candidate that is locked
//    (one exact alias, or a family narrowed by a spoken size / pack) with score >= 0.9;
//  - no context-dependent word in the utterance (hatao, remove, aakku, karo, last, illa, nahi,
//    change, ...): those refer to lines already on the bill and need the LLM.
// The result is the same ProposedCall shape the LLM produces, so validate.ts, the echo and the
// response are built by exactly the same code as on the LLM path.
import type { VoiceMode } from '../contracts/voice.ts';
import type { ItemSegmentInfo, ProposedCall, SegmentInfo } from './types.ts';

export const FAST_PATH_MIN_SCORE = 0.9;

const EXPIRY_TALK: ReadonlySet<string> = new Set(['expire', 'expired', 'expires', 'expiring', 'expiry', 'expiri', 'expairy', 'ekspayar', 'kaalavadhi', 'kalavadhi', 'kaalavathi']);
const OFFER_TALK: ReadonlySet<string> = new Set([
  'damage', 'damaged', 'damages', 'demage', 'kettupochu', 'discount', 'discounts', 'diskount', 'discaunt', 'offer', 'offers', 'ofer', 'free',
  'kammi', 'kami', 'thallupadi', 'thallubadi', 'thalupadi', 'chhoot', 'choot', 'chhut', 'chut',
]);
const UNSUPPORTED_WORDS = [...EXPIRY_TALK, ...OFFER_TALK, 'kettu'];

/** Words that make an utterance depend on what is already on the bill. */
export const CONTEXT_WORDS: ReadonlySet<string> = new Set([
  // the list from the audit
  'hatao', 'remove', 'aakku', 'karo', 'last', 'illa', 'nahi', 'change',
  // close relatives heard at the counter
  'hata', 'hatado', 'hatana', 'nikalo', 'nikaal', 'delete', 'venda', 'vendam', 'vendaam', 'illai', 'nahin', 'mat',
  'aakkunga', 'aakunga', 'maathu', 'maatru', 'badlo', 'badal', 'instead', 'wrong', 'galat', 'thappu', 'minus', 'kam', 'not',
  // expiry / damage / discount talk is never a plain sale (audit: "Maggi expire aagiduchu" added 1 Maggi)
  ...UNSUPPORTED_WORDS,
]);

/** Expiry changes, damage, discounts, offers: not a sale, and not supported by voice (pipeline.ts). */
export function unsupportedKind(text: string): 'expiry' | 'offer' | null {
  const w = text.toLowerCase().replace(/\bbill\s+free\b/g, 'bill 3').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  if (w.some((x) => EXPIRY_TALK.has(x))) return 'expiry';
  if (w.some((x, i) => OFFER_TALK.has(x) || (x === 'kettu' && /^(pochu|poyiduchu|poiduchu|pochi|pogiduchu)$/.test(w[i + 1] ?? '')))) return 'offer';
  return null;
}

/**
 * The line that answers such a sentence at the counter without the model, or null when it is read as
 * usual: the expiring-items question, and a stock receipt or new item said with its expiry. Before
 * this, "Maggi expire aagiduchu" went to the model, which answered with Maggi's stock count.
 */
export function unsupportedReply(text: string, segments: readonly SegmentInfo[]): 'expiry' | 'offer' | null {
  const kind = unsupportedKind(text);
  if (!kind) return null;
  // "kammi" (less) is also said about stock ("Maggi stock kammi-ya irukka"): read as usual then.
  const asksStock = /\bstock\b/i.test(text) || segments.some((s) => s.type === 'item' && s.role === 'stock_query');
  if (asksStock && unsupportedKind(text.replace(/\bkamm?i\b/gi, ' ')) === null) return null;
  for (const s of segments) {
    if (s.type === 'command') {
      if (s.command.kind === 'query_expiring') return null;
    } else if (s.role === 'receive_stock' || s.role === 'add_product') {
      // "pathu Maggi aaya, expiry theriyala": still a receipt, only its date is missing.
      if (s.expiry || kind === 'expiry') return null;
    } else if (s.expiry) return null;
  }
  return kind;
}

export function hasContextWord(text: string): boolean {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .some((w) => CONTEXT_WORDS.has(w));
}

/** True when the matcher has settled this segment on its own. */
export function isLocked(s: ItemSegmentInfo): boolean {
  const best = s.candidates[0];
  return !!best && best.locked === true && best.score >= FAST_PATH_MIN_SCORE && best.qty > 0 && !s.qty_suspect && !s.weak;
}

/**
 * The add_items calls for an utterance the matcher fully resolved, or null when the LLM is needed.
 * `segments` are the segments the LLM would have been shown (spoken order, commands included).
 * One call per run of items between commands: the bill commands themselves are emitted by validate.ts,
 * and items with no bill_no go to the bill that is active at that point (sticky bill).
 */
export function fastPathCalls(mode: VoiceMode, text: string, segments: readonly SegmentInfo[]): ProposedCall[] | null {
  if (mode !== 'owner') return null;
  const items = segments.filter((s): s is ItemSegmentInfo => s.type === 'item');
  if (items.length === 0 || hasContextWord(text) || !items.every((s) => isLocked(s) || s.pack_doubt)) return null;

  const calls: ProposedCall[] = [];
  let run: unknown[] = [];
  const flush = (): void => {
    if (run.length) calls.push({ name: 'add_items', args: { items: run }, parsed: true });
    run = [];
  };
  for (const s of segments) {
    if (s.type === 'command') {
      flush();
      continue;
    }
    // "half Maggi", "250 ml oil": validate.ts asks, the other items are added.
    if (s.pack_doubt) continue;
    const best = s.candidates[0] as ItemSegmentInfo['candidates'][number];
    run.push({
      shop_product_id: best.shop_product_id,
      qty: best.qty,
      unit: best.unit,
      spoken: s.product_phrase || s.raw,
      confidence: best.score,
    });
  }
  flush();
  return calls;
}
