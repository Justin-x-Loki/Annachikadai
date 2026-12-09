// Client-side view of every RPC: the shared contract (`@shared/contracts/rpc.ts`) plus the RPCs
// added in round 3 by the client track (migrations 0010, 0011). They live here because the shared
// contracts folder belongs to the voice track; once both tracks merge they can move there unchanged.
import type { RpcFunctions } from '@shared/contracts/rpc.ts';
import type { StockMovementType, Uuid } from '@shared/contracts/types.ts';

export interface StockAdjustment {
  shop_product_id: Uuid;
  name: string;
  /** Stock after the change: packs, or kg / l for loose goods. */
  stock: number;
  delta: number;
  type: Extract<StockMovementType, 'receipt' | 'adjustment'>;
  movement_id: Uuid;
}

export interface ClientRpcFunctions extends RpcFunctions {
  /** Owner only, own shop (0010). delta > 0 = receipt, delta < 0 = adjustment; writes the ledger. */
  adjust_stock: {
    args: { p_shop_product_id: Uuid; p_delta: number; p_reason: string | null };
    returns: StockAdjustment;
  };
}

export type ClientRpcName = keyof ClientRpcFunctions;
export type ClientRpcArgs<N extends ClientRpcName> = ClientRpcFunctions[N]['args'];
export type ClientRpcReturns<N extends ClientRpcName> = ClientRpcFunctions[N]['returns'];
