// Distributor mode (migration 0023): speech from the owner's Supply screen (context.mode 'supply').
//
// The owner is putting together an order for the distributor ("pathu Surf, anju Maggi", "das Surf
// aur paanch Maggi", "10 Surf 5 Maggi … send"). It reuses the scan sheet's deterministic reading
// (scan.ts: every item piece is a quantity line, "How many?" when no number was heard, no model),
// with these differences:
//  - no barcode, no photo, no new-item card, no rate: only quantity lines and questions;
//  - "send" / "anuppu" / "bhejo" / "order podu" ends the order: one close_bill intent, which the app
//    turns into "Send this order?" (confirmed by a spoken yes or a tap). The words are cut out before
//    segmenting, so "send" is never read as a product;
//  - the questions speak of ordering ("How many to order?"), not of stock that came in.
// The app also filters the reply (src/owner/supplyVoice.ts SUPPLY_SAFE): nothing here touches a bill.
import type { Intent, IntentType } from '../contracts/intents.ts';
import type { Language } from '../contracts/types.ts';
import { clarifyText, type ClarifyKind } from './echo-text.ts';

/** Intents a supply-mode reply may carry. */
export const SUPPLY_ALLOWED: ReadonlySet<IntentType> = new Set<IntentType>([
  'receive_stock',
  'ask_clarification',
  'query_stock',
  'close_bill',
]);

// Latin-script words (Tanglish / Hinglish / English) and native-script ones. Multi-word phrases first.
const SEND_PHRASES: readonly RegExp[] = [
  /\b(?:place|send|confirm)\s+(?:the\s+)?order\b/giu,
  /\border\s+(?:podu|podunga|pannu|pannunga|anuppu|anuppunga|karo|kar\s+do|bhejo|bhej\s+do|confirm)\b/giu,
  /\bbhej\s+do\b/giu,
  /\b(?:send\s+it|send|anuppu|anuppunga|anupunga|anuppidu|anupu|bhejo|bhejiye|bhejdo)\b/giu,
  /(?:அனுப்பு(?:ங்க|ங்கள்)?|அனுப்பிடு|ஆர்டர்\s*போடு)/gu,
  /(?:भेजो|भेज\s*दो|भेजिए|ऑर्डर\s*करो)/gu,
];

/** Cuts the "send the order" words out. `send` is true when any was said. */
export function stripSendWords(text: string): { text: string; send: boolean } {
  let out = text;
  let send = false;
  for (const re of SEND_PHRASES) {
    out = out.replace(re, () => {
      send = true;
      return ' ';
    });
  }
  return { text: out.replace(/\s+/g, ' ').replace(/^[\s,.;]+|[\s,.;]+$/g, '').trim(), send };
}

/** Scan-sheet questions and the supply wording that replaces them. */
const SUPPLY_KIND: Partial<Record<ClarifyKind, ClarifyKind>> = {
  scan_qty: 'supply_qty',
  scan_big: 'supply_big',
  scan_which: 'supply_which',
  scan_which_new: 'supply_which',
  scan_only: 'supply_only',
  scan_hint: 'supply_only',
  scan_one: 'supply_one',
  scan_linked: 'supply_qty',
  scan_stock_bill: 'supply_only',
};

/**
 * Supply-mode intents from the scan-mode ones: only quantity lines and questions, questions in
 * ordering words, and close_bill last when "send" was said. Nothing usable and no send: one hint.
 */
export function supplyIntents(intents: readonly Intent[], language: Language, opts: { send: boolean; transcript: string }, notes: string[]): Intent[] {
  const swap = new Map<string, string>();
  for (const [from, to] of Object.entries(SUPPLY_KIND)) swap.set(clarifyText(language, from as ClarifyKind), clarifyText(language, to as ClarifyKind));
  const out: Intent[] = [];
  for (const i of intents) {
    if (!SUPPLY_ALLOWED.has(i.type)) {
      notes.push(`supply: dropped ${i.type}`);
      continue;
    }
    if (i.type === 'ask_clarification') {
      // A bare hint ("Say the item and how many came in") is dropped when "send" carries the turn.
      if (opts.send && i.options.length === 0) continue;
      out.push({ ...i, question: swap.get(i.question) ?? i.question, then: 'receive_stock' });
      continue;
    }
    out.push(i);
  }
  if (opts.send) out.push({ type: 'close_bill' });
  if (out.length === 0) {
    out.push({ type: 'ask_clarification', question: clarifyText(language, 'supply_only'), options: [], spoken_phrase: opts.transcript, then: 'receive_stock' });
  }
  return out;
}
