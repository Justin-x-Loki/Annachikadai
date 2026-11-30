// Signature only (Wave 0). Implemented by task 2D (zustand + persist to localStorage).
import type { Intent } from '@shared/contracts/intents.ts';
import type { RpcReturns } from '@shared/contracts/rpc.ts';
import type { BillLine, CatalogueItem, Uuid } from '@shared/contracts/types.ts';

export interface CartStore {
  shopId: Uuid | null;
  lines: BillLine[];
  /** Switching shops clears the cart. */
  setShop(shopId: Uuid): void;
  add(item: CatalogueItem, qty: number): void;
  remove(shopProductId: Uuid | 'last'): void;
  setQty(shopProductId: Uuid, qty: number): void;
  clear(): void;
  applyIntents(intents: readonly Intent[], catalogue: ReadonlyMap<Uuid, CatalogueItem>): void;
  totalPaise(): number;
  /** Calls rpc place_order; clears the cart on success. */
  placeOrder(): Promise<RpcReturns<'place_order'>>;
}
