// Argument and return types for every Postgres RPC (implementation_plan.md §2 "Server logic").
// Argument names match the SQL parameter names exactly (supabase.rpc(name, args)).
import type {
  CustomerOrder,
  CustomerOrderItem,
  Language,
  OrderStatus,
  PaymentMode,
  StockBand,
  Unit,
  Uuid,
} from './types.ts';

/** A line as sent by the client. The DB re-prices it; client prices are never trusted. */
export interface RpcLineInput {
  shop_product_id: Uuid;
  qty: number;
}

export interface PricedLine {
  shop_product_id: Uuid;
  name: string;
  qty: number;
  unit: Unit;
  rate_paise: number;
  amount_paise: number;
}

export interface RpcFunctions {
  /** Owner only, own shop. One transaction: bill + items + stock movements + stock decrement
   *  (+ order completed when p_order_id is set). Idempotent on p_client_bill_id. */
  close_bill: {
    args: {
      p_client_bill_id: Uuid;
      p_bill_no: number;
      p_lines: RpcLineInput[];
      p_order_id: Uuid | null;
    };
    returns: {
      bill_id: Uuid;
      shop_id: Uuid;
      bill_no: number;
      total_paise: number;
      lines: PricedLine[];
      created_at: string;
      /** false when this call was a retry of an already-closed bill. */
      created: boolean;
    };
  };

  /** Owner only, own shop. */
  mark_bill_paid: {
    args: { p_bill_id: Uuid; p_mode: PaymentMode };
    returns: { bill_id: Uuid; status: 'paid'; payment_mode: PaymentMode; paid_at: string };
  };

  /** Customer only. Validates stock, re-prices, allocates a 4-digit code. */
  place_order: {
    args: { p_shop_id: Uuid; p_items: RpcLineInput[] };
    returns: { order_id: Uuid; order_code: string; total_paise: number; status: OrderStatus };
  };

  /** Owner only, own shop. placed → ready. */
  mark_order_ready: {
    args: { p_order_code: string };
    returns: { order_id: Uuid; order_code: string; status: OrderStatus };
  };

  /** Owner only, own shop. Returns a ready/placed order with items, for loading into a bill. */
  pickup_order: {
    args: { p_code: string };
    returns: CustomerOrder & { items: CustomerOrderItem[] };
  };

  /** Owner only, own shop. Saves a phrase as a shop alias (tapped choice chip). */
  upsert_alias: {
    args: { p_phrase: string; p_language: Language; p_product_id: Uuid };
    returns: { alias_id: Uuid };
  };

  /** Read-only (security invoker). Up to 3 in-stock substitutes, closest first. */
  get_substitutes: {
    args: { p_shop_product_id: Uuid };
    returns: {
      shop_product_id: Uuid;
      name: string;
      price_paise: number;
      price_diff_paise: number;
      stock_band: StockBand;
    }[];
  };
}

export type RpcName = keyof RpcFunctions;
export type RpcArgs<N extends RpcName> = RpcFunctions[N]['args'];
export type RpcReturns<N extends RpcName> = RpcFunctions[N]['returns'];
