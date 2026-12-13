// Pickup by order code (audit 3.3): one entry point for the Orders screen and for voice.
// Checks for a free bill BEFORE calling the RPC, and never loads the same order twice.
import type { BillNo, CustomerOrder, CustomerOrderItem } from '@shared/contracts/types.ts';

import { pickupOrder as pickupOrderRpc } from '@/lib/db.ts';

import { billForOrder, lowestFreeBillNo, noFreeBillMessage, type BillsState } from './applyIntents.ts';
import { useBillStore } from './billStore.ts';
import { t } from '@/lib/i18n.ts';

export interface PickupResult {
  billNo: BillNo;
  order: CustomerOrder & { items: CustomerOrderItem[] };
}

/**
 * Pure pre-check. Returns the message to show when pickup cannot start, else null.
 * `knownOrderId` is the order's id when the caller already has it (the Orders list does).
 */
export function pickupBlocker(state: BillsState, orderCode: string, knownOrderId?: string | null): string | null {
  if (knownOrderId) {
    const on = billForOrder(state, knownOrderId);
    if (on !== null) return t('orders.alreadyOnBill', { code: orderCode, n: on });
  }
  if (lowestFreeBillNo(state) === null) return noFreeBillMessage(state);
  return null;
}

/**
 * Loads a customer order into the lowest free bill and makes it the active bill.
 * Throws an Error with a message fit for a toast (no free bill, already on a bill, unknown code…).
 */
export async function pickupOrderToBill(orderCode: string, knownOrderId?: string | null): Promise<PickupResult> {
  const code = orderCode.replace(/\D/g, '');
  if (code.length !== 4) throw new Error(t('orders.codeDigits'));
  const store = useBillStore.getState();
  const blocker = pickupBlocker(store, code, knownOrderId);
  if (blocker) throw new Error(blocker);
  const order = await pickupOrderRpc({ p_code: code });
  // Re-checked inside the store: the order id is only known for sure now.
  const billNo = useBillStore.getState().loadOrderIntoNewBill(order);
  return { billNo, order };
}
