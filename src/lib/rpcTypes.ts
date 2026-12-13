// Client-side view of every RPC: the shared contract (`@shared/contracts/rpc.ts`) plus the RPCs
// added in round 3 by the client track (migrations 0010, 0011). They live here because the shared
// contracts folder belongs to the voice track; once both tracks merge they can move there unchanged.
import type { RpcFunctions } from '@shared/contracts/rpc.ts';
import type { Language, StockMovementType, Unit, Uuid } from '@shared/contracts/types.ts';

export interface StockAdjustment {
  shop_product_id: Uuid;
  name: string;
  /** Stock after the change: packs, or kg / l for loose goods. */
  stock: number;
  delta: number;
  type: Extract<StockMovementType, 'receipt' | 'adjustment'>;
  movement_id: Uuid;
  /** Nearest expiry after the change (0016). Absent on a database without 0016. */
  expires_on?: string | null;
  /** Expiry before the change (4-argument adjust_stock only), so Undo can put it back. */
  previous_expires_on?: string | null;
  /** How much of the stock carries `expires_on`, and the next later date (0021). */
  expiry_qty?: number | null;
  next_expires_on?: string | null;
  /** True on a database with stock batches (0021): its Undo puts the dates back by itself. */
  batches?: boolean;
}

/** set_expiry (0016). */
export interface ExpiryChange {
  shop_product_id: Uuid;
  name: string;
  stock: number;
  /** YYYY-MM-DD or null. */
  expires_on: string | null;
  /** 0021, as in StockAdjustment. */
  expiry_qty?: number | null;
  next_expires_on?: string | null;
}

/** One row of get_expiring / briefing.expiring (0016). `unit` is the selling unit (kg / l / pcs). */
export interface ExpiringItem {
  shop_product_id: Uuid;
  sku: string;
  name: string;
  brand: string | null;
  unit: Unit;
  is_loose: boolean;
  stock: number;
  /** YYYY-MM-DD (IST calendar day). */
  expires_on: string;
  /** expires_on - today: negative = already expired, 0 = today. */
  days_left: number;
  /** 0021: how much carries `expires_on`; how much is already past its date (all of it). */
  expiry_qty?: number | null;
  expired_qty?: number | null;
  next_expires_on?: string | null;
}

/** The shops row as update_shop_settings returns it (0015). */
export interface ShopRowResult {
  id: Uuid;
  name: string;
  area: string;
  upi_vpa: string;
  languages: Language[];
  is_test: boolean;
  created_at: string;
  ui_language: Language | null;
  onboarded_at: string | null;
}

/** create_product (0017). A CatalogueItem plus what happened. */
export interface CreatedProduct {
  shop_product_id: Uuid;
  product_id: Uuid;
  sku: string;
  name: string;
  brand: string | null;
  category: string;
  pack_size: number | null;
  unit: Unit;
  is_loose: boolean;
  mrp_paise: number;
  price_paise: number;
  stock: number;
  reorder_level: number;
  expires_on: string | null;
  /** false: the shop already sold this product; nothing was changed. */
  created: boolean;
  /** true: a new global products row was made (else an existing one was reused). */
  product_created: boolean;
  movement_id: Uuid | null;
  /** 0019: the product's barcode (canonical digits), null when none / older database. */
  gtin?: string | null;
  /** 0019: this call saved p_gtin onto the product (new product, or a name match without one). */
  gtin_saved?: boolean;
}

/** set_product_gtin (0019). `changed: false` = the item already had exactly this barcode. */
export interface GtinChange {
  shop_product_id: Uuid;
  product_id: Uuid;
  name: string;
  gtin: string;
  changed: boolean;
}

/** set_price (0012): the price after the change, with the old one and the product's MRP. */
export interface PriceChange {
  shop_product_id: Uuid;
  name: string;
  price_paise: number;
  old_price_paise: number;
  mrp_paise: number;
  /** 0018: true when a pack good's new price is above its printed MRP (a warning, not a block). */
  above_mrp?: boolean;
}

/** One line of a bill as edit_bill returns it (0022). */
export interface BillLine {
  shop_product_id: Uuid;
  name: string;
  qty: number;
  unit: Unit;
  rate_paise: number;
  amount_paise: number;
}

/** edit_bill (0022): the bill after the edit. */
export interface EditedBill {
  bill_id: Uuid;
  invoice_no: number | null;
  status: 'closed' | 'paid';
  total_paise: number;
  payment_mode: 'cash' | 'upi' | 'credit' | null;
  paid_at: string | null;
  lines: BillLine[];
}

/** delete_bill (0022). */
export interface DeletedBill {
  bill_id: Uuid;
  invoice_no: number | null;
  total_paise: number;
  deleted: true;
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
  /** 0016: items expiring within 7 days (or already past), soonest first, at most 8. */
  expiring?: ExpiringItem[];
  expiring_count?: number;
}

export interface ClientRpcFunctions extends RpcFunctions {
  /** Owner only, own shop, read-only (0011). */
  get_briefing: { args: { p_shop_id: Uuid }; returns: Briefing };
  /** Owner only, own shop (0010). delta > 0 = receipt, delta < 0 = adjustment; writes the ledger. */
  adjust_stock: {
    /** p_expires_on (0016) selects the 4-argument form; leave it out for the 0010 form. */
    args: { p_shop_product_id: Uuid; p_delta: number; p_reason: string | null; p_expires_on?: string | null };
    returns: StockAdjustment;
  };
  /** Owner only, own shop (0012 / 0014 / 0018). ₹1 .. ₹1 lakh; flags above_mrp, never blocks. */
  set_price: {
    args: { p_shop_product_id: Uuid; p_price_paise: number };
    returns: PriceChange;
  };
  /** 0016: set / clear the nearest expiry without a stock change. */
  set_expiry: { args: { p_shop_product_id: Uuid; p_expires_on: string | null }; returns: ExpiryChange };
  /** 0016: stock > 0 and expiring within p_days (past included), soonest first. */
  get_expiring: { args: { p_days?: number }; returns: ExpiringItem[] };
  /** 0015: null leaves a field unchanged; a language also stamps onboarded_at once. */
  update_shop_settings: {
    args: { p_ui_language: Language | null; p_upi_vpa: string | null; p_name: string | null };
    returns: ShopRowResult;
  };
  /** 0017: new item for the caller's shop (reuses a matching global product). */
  create_product: {
    args: {
      p_name: string;
      p_brand: string | null;
      p_category: string | null;
      p_pack_size: number | null;
      p_unit: Unit;
      p_is_loose: boolean;
      p_mrp_paise: number | null;
      p_price_paise: number;
      p_qty: number;
      p_expiry: string | null;
      /** 0019: barcode (8/12/13/14 digits). Leave it out on a database without 0019. */
      p_gtin?: string | null;
    };
    returns: CreatedProduct;
  };
  /** 0019: attach a barcode to an item the caller's shop sells; only when it has none yet. */
  set_product_gtin: { args: { p_shop_product_id: Uuid; p_gtin: string }; returns: GtinChange };
  /** 0022: replace a closed bill's lines (old items keep their rate) and set its payment mode
   *  (null = unpaid). Stock moves by the difference. */
  edit_bill: {
    args: {
      p_bill_id: Uuid;
      p_lines: { shop_product_id: Uuid; qty: number }[];
      p_payment_mode: 'cash' | 'upi' | 'credit' | null;
    };
    returns: EditedBill;
  };
  /** 0022: delete a closed bill; its stock goes back on the shelf. */
  delete_bill: { args: { p_bill_id: Uuid }; returns: DeletedBill };
}

export type ClientRpcName = keyof ClientRpcFunctions;
export type ClientRpcArgs<N extends ClientRpcName> = ClientRpcFunctions[N]['args'];
export type ClientRpcReturns<N extends ClientRpcName> = ClientRpcFunctions[N]['returns'];
