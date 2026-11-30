// Signature only (Wave 0). Implemented by task 2B as a PURE reducer.
import type { IntentOf, Intent } from '@shared/contracts/intents.ts';
import type { BillNo, CatalogueItem, OpenBill, Uuid } from '@shared/contracts/types.ts';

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

export function applyIntents(
  _state: BillsState,
  _intents: readonly Intent[],
  _catalogue: CatalogueIndex,
  _newId: () => string,
): ApplyResult {
  throw new Error('applyIntents: not implemented (task 2B)');
}
