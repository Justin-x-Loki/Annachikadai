// Client-side view of every RPC: the shared contract (`@shared/contracts/rpc.ts`) plus the RPCs
// added in round 3 by the client track (migrations 0010, 0011). They live here because the shared
// contracts folder belongs to the voice track; once both tracks merge they can move there unchanged.
import type { RpcFunctions } from '@shared/contracts/rpc.ts';
import type { StockMovementType, Unit, Uuid } from '@shared/contracts/types.ts';

export interface StockAdjustment {
  shop_product_id: Uuid;
  name: string;
  /** Stock after the change: packs, or kg / l for loose goods. */
  stock: number;
  delta: number;
  type: Extract<StockMovementType, 'receipt' | 'adjustment'>;
  movement_id: Uuid;
}

/** set_price (0012): the price after the change, with the old one and the product's MRP. */
export interface PriceChange {
  shop_product_id: Uuid;
  name: string;
  price_paise: number;
  old_price_paise: number;
  mrp_paise: number;
}

/** One item in the briefing's stock lists. `unit` is the selling unit: kg / l, or 'pcs' for packs. */
export interface BriefingStockItem {
  shop_product_id: Uuid;
  sku: string;
  name: string;
  unit: Unit;
  is_loose: boolean;
  stock: number;
  reorder_level: number;
}

/** A product that sold at least 2x its normal rate in last year's festival window and is short now. */
export interface BriefingFestivalItem {
  shop_product_id: Uuid;
  sku: string;
  name: string;
  unit: Unit;
  is_loose: boolean;
  /** Daily rate in last year's window / daily rate in a normal fortnight. */
  uplift: number;
  last_year_qty: number;
  normal_fortnight_qty: number;
  /** What the shop should hold for the window: last year's window quantity. */
  expected_need: number;
  stock: number;
}

export interface BriefingFestival {
  name: string;
  name_ta: string | null;
  name_hi: string | null;
  /** YYYY-MM-DD */
  date: string;
  days_away: number;
  last_year_from: string;
  last_year_to: string;
  items: BriefingFestivalItem[];
}

/** Result of rpc get_briefing (migration 0011). Dates are IST calendar days. */
export interface Briefing {
  shop_id: Uuid;
  generated_at: string;
  today: string;
  yesterday: { date: string; total_paise: number; bill_count: number };
  out_of_stock_count: number;
  /** At most 8, most-sold first. */
  out_of_stock: BriefingStockItem[];
  low_stock_count: number;
  /** At most 8, most-sold first. 0 < stock <= reorder level. */
  low_stock: BriefingStockItem[];
  /** Customer orders waiting to be packed (status placed). */
  pending_orders: number;
  /** Packed and waiting for pickup (status ready). */
  ready_orders: number;
  /** Festivals in the next 45 days, soonest first. */
  festivals: BriefingFestival[];
}

export interface ClientRpcFunctions extends RpcFunctions {
  /** Owner only, own shop, read-only (0011). */
  get_briefing: { args: { p_shop_id: Uuid }; returns: Briefing };
  /** Owner only, own shop (0010). delta > 0 = receipt, delta < 0 = adjustment; writes the ledger. */
  adjust_stock: {
    args: { p_shop_product_id: Uuid; p_delta: number; p_reason: string | null };
    returns: StockAdjustment;
  };
  /** Owner only, own shop (0012). ₹1 .. ₹1 lakh, never above the MRP. */
  set_price: {
    args: { p_shop_product_id: Uuid; p_price_paise: number };
    returns: PriceChange;
  };
}

export type ClientRpcName = keyof ClientRpcFunctions;
export type ClientRpcArgs<N extends ClientRpcName> = ClientRpcFunctions[N]['args'];
export type ClientRpcReturns<N extends ClientRpcName> = ClientRpcFunctions[N]['returns'];
