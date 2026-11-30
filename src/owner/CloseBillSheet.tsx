// Props contract (Wave 0). Implemented by task 2C.
import type { RpcReturns } from '@shared/contracts/rpc.ts';
import type { OpenBill, PaymentMode, Shop } from '@shared/contracts/types.ts';

export interface CloseBillSheetProps {
  visible: boolean;
  bill: OpenBill;
  shop: Pick<Shop, 'id' | 'name' | 'upi_vpa'>;
  /** Called after rpc close_bill succeeds (receipt + QR are then shown). */
  onClosed(result: RpcReturns<'close_bill'>): void;
  /** Called after rpc mark_bill_paid succeeds. */
  onPaid(mode: PaymentMode): void;
  onDismiss(): void;
}

export function CloseBillSheet(_props: CloseBillSheetProps): null {
  return null; // MOCK: remove in wave 2 (task 2C)
}
