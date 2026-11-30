// Signature only (Wave 0). Implemented by task 2B (zustand + persist to localStorage).
import type { Intent } from '@shared/contracts/intents.ts';
import type { RpcReturns } from '@shared/contracts/rpc.ts';
import type { BillNo, CustomerOrder, CustomerOrderItem } from '@shared/contracts/types.ts';

import type { ApplyResult, BillsState, CatalogueIndex } from './applyIntents.ts';

export interface BillStore extends BillsState {
  /** Undo stack: one entry per applied intent batch. */
  history: BillsState[];
  applyIntents(intents: readonly Intent[], catalogue: CatalogueIndex): ApplyResult;
  undo(): void;
  setActive(billNo: BillNo): void;
  /** Pickup by order code: opens the lowest free bill number with the order's lines. */
  loadOrderIntoNewBill(order: CustomerOrder & { items: CustomerOrderItem[] }): BillNo;
  /** Calls rpc close_bill (idempotent on client_bill_id) and removes the bill on success. */
  closeBill(billNo: BillNo): Promise<RpcReturns<'close_bill'>>;
  cancelBill(billNo: BillNo): void;
}
