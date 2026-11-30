// Realtime hook signatures (Wave 0). Bodies implemented by task 2E:
// subscribe + cleanup, and refetch on subscribe, reconnect and window focus.
import type { CustomerOrder, StockBand, Uuid } from '@shared/contracts/types.ts';

export interface ShopOrdersResult {
  orders: CustomerOrder[];
  loading: boolean;
  refetch(): Promise<void>;
}

/** Owner inbox: postgres_changes on customer_orders filtered by shop_id. */
export function useShopOrders(_shopId: Uuid | null): ShopOrdersResult {
  // MOCK: remove in wave 2 (task 2E)
  return { orders: [], loading: false, refetch: async () => {} };
}

export interface OrderChannelResult {
  order: CustomerOrder | null;
  loading: boolean;
}

/** Customer order page: postgres_changes on customer_orders filtered by id. */
export function useOrderChannel(_orderId: Uuid | null): OrderChannelResult {
  // MOCK: remove in wave 2 (task 2E)
  return { order: null, loading: false };
}

export interface StockChannelResult {
  /** Keyed by shop_product_id. */
  bands: Record<Uuid, StockBand>;
  loading: boolean;
}

/** Customer shop screen: postgres_changes on shop_products filtered by shop_id. */
export function useStockChannel(_shopId: Uuid | null): StockChannelResult {
  // MOCK: remove in wave 2 (task 2E)
  return { bands: {}, loading: false };
}
