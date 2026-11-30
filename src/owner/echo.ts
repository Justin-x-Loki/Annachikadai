// Spoken/visible echo built from the resulting bill state (implemented by task 2B).
import type { BillNo } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { billTotalPaise, type ApplyResult, type BillsState } from './applyIntents.ts';

function itemsText(n: number): string {
  return `${n} ${n === 1 ? 'item' : 'items'}`;
}

/** "Bill 1, 3 items, ₹412". Null when the bill is not open. */
export function billSummary(state: BillsState, billNo: BillNo): string | null {
  const bill = state.bills[billNo];
  if (!bill) return null;
  return `Bill ${billNo}, ${itemsText(bill.lines.length)}, ${formatINR(billTotalPaise(bill))}`;
}

/**
 * Echo for one utterance. Uses the resulting state when something bill-related changed;
 * otherwise falls back to the server's `echo_text`.
 */
export function buildEcho(prev: BillsState, result: ApplyResult, serverEcho: string): string {
  const parts: string[] = [];
  const next = result.state;

  if (result.closeRequested !== null) {
    const s = billSummary(next, result.closeRequested);
    if (s) parts.push(`${s}, closing`);
  } else {
    for (const k of Object.keys(prev.bills)) {
      if (!next.bills[Number(k) as BillNo]) parts.push(`Bill ${k} cancelled`);
    }
    const a = next.active;
    if (a !== null) {
      const changed = JSON.stringify(prev.bills[a]) !== JSON.stringify(next.bills[a]);
      if (changed) {
        const s = billSummary(next, a);
        if (s) parts.push(s);
      } else if (a !== prev.active && parts.length === 0) {
        parts.push(`Bill ${a}`);
      }
    }
  }
  for (const code of result.ordersReady) parts.push(`Order ${code} ready`);

  if (parts.length > 0) return parts.join('. ');
  const q = result.clarifications[0];
  if (q) return q.spoken_phrase || q.question;
  return serverEcho;
}
