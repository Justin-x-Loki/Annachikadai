// Shared domain types. Pure TS: runs in Deno (Edge Functions), Metro (app) and Vitest.
// Money is always integer paise. Quantities are numbers (packs for pack goods, kg/l for loose goods).

export type Uuid = string;

export const LANGUAGES = ['ta', 'hi', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

/** Canonical units. `pcs` = packs / pieces. Loose goods use kg or l. */
export const UNITS = ['kg', 'g', 'l', 'ml', 'pcs'] as const;
export type Unit = (typeof UNITS)[number];

export const ROLES = ['owner', 'customer', 'distributor'] as const;
export type Role = (typeof ROLES)[number];

export const PAYMENT_MODES = ['upi', 'cash', 'credit'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const BILL_STATUSES = ['closed', 'paid'] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

export const ORDER_STATUSES = ['placed', 'ready', 'completed', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const STOCK_MOVEMENT_TYPES = ['sale', 'receipt', 'adjustment'] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

/** What customers see. Never an exact count (PRD CM-3). */
export const STOCK_BANDS = ['in_stock', 'few_left', 'out_of_stock'] as const;
export type StockBand = (typeof STOCK_BANDS)[number];

export const MAX_OPEN_BILLS = 5;
export type BillNo = 1 | 2 | 3 | 4 | 5;

export interface Shop {
  id: Uuid;
  name: string;
  area: string;
  upi_vpa: string;
  languages: Language[];
  is_test: boolean;
}

export interface Product {
  id: Uuid;
  /** Natural key, used by the seed for idempotent upserts. */
  sku: string;
  name: string; // canonical English name, e.g. "Fortune Sunflower Oil 1 L"
  brand: string | null;
  category: string;
  /** Pack size in `unit` (e.g. 1 for "1 L", 500 for "500 g"). Null for loose goods. */
  pack_size: number | null;
  unit: Unit;
  /** Loose goods are sold by weight/volume in `unit` (kg or l); price is per 1 unit. */
  is_loose: boolean;
  mrp_paise: number;
}

export interface ShopProduct {
  id: Uuid;
  shop_id: Uuid;
  product_id: Uuid;
  /** Shop's own rate (PRD OB-5): per pack, or per kg/l for loose goods. */
  price_paise: number;
  /** Packs, or kg/l for loose goods. */
  stock: number;
  reorder_level: number;
}

export interface Alias {
  id: Uuid;
  phrase: string; // normalised lowercase
  language: Language;
  product_id: Uuid;
  /** Null = global alias; otherwise learned for one shop. */
  shop_id: Uuid | null;
}

/** Joined row the matcher and the UI use: one sellable item in one shop. */
export interface CatalogueItem {
  shop_product_id: Uuid;
  product_id: Uuid;
  name: string;
  brand: string | null;
  category: string;
  pack_size: number | null;
  unit: Unit;
  is_loose: boolean;
  price_paise: number;
  mrp_paise: number;
  stock: number;
  reorder_level: number;
  /** Barcode (canonical digits, migration 0019); null / absent when not known. */
  gtin?: string | null;
}

export interface Profile {
  user_id: Uuid;
  role: Role;
  shop_id: Uuid | null;
  /** Distributors only (migration 0023). */
  distributor_id?: Uuid | null;
  display_name: string | null;
}

/** A line on an open (client-side) bill or cart. */
export interface BillLine {
  line_id: string; // client-generated
  shop_product_id: Uuid;
  name: string;
  qty: number;
  unit: Unit;
  rate_paise: number;
  amount_paise: number;
  spoken?: string;
  confidence: number; // 0..1
  /** Low confidence: shown with a "?" marker and choice chips (PRD OB-9). */
  uncertain: boolean;
  choices?: { shop_product_id: Uuid; label: string }[];
}

export interface OpenBill {
  bill_no: BillNo;
  /** Idempotency key sent to close_bill. */
  client_bill_id: Uuid;
  lines: BillLine[];
  /** Set when the bill was loaded from a customer order at pickup. */
  order_id: Uuid | null;
  opened_at: string; // ISO
}

export interface Bill {
  id: Uuid;
  shop_id: Uuid;
  client_bill_id: Uuid;
  bill_no: number;
  status: BillStatus;
  total_paise: number;
  payment_mode: PaymentMode | null;
  order_id: Uuid | null;
  /** Null if the owner account was later deleted. */
  created_by: Uuid | null;
  created_at: string;
  paid_at: string | null;
}

export interface BillItem {
  id: Uuid;
  bill_id: Uuid;
  shop_product_id: Uuid;
  name: string;
  qty: number;
  unit: Unit;
  rate_paise: number;
  amount_paise: number;
}

export interface CustomerOrderItem {
  id: Uuid;
  order_id: Uuid;
  shop_product_id: Uuid;
  name: string;
  qty: number;
  unit: Unit;
  rate_paise: number;
  amount_paise: number;
}

export interface CustomerOrder {
  id: Uuid;
  shop_id: Uuid;
  customer_id: Uuid;
  order_code: string; // 4 digits, unique among the shop's active orders
  status: OrderStatus;
  total_paise: number;
  created_at: string;
  ready_at: string | null;
  completed_at: string | null;
  items?: CustomerOrderItem[];
}

// ---------------------------------------------------------------------------
// Distributor mode (migration 0023)
// ---------------------------------------------------------------------------

export interface Distributor {
  id: Uuid;
  name: string;
  area: string;
  phone: string | null;
  upi_vpa: string;
}

export const SUPPLY_KINDS = ['restock', 'return'] as const;
export type SupplyKind = (typeof SUPPLY_KINDS)[number];

/** How a return is settled: the same qty replaced free, or its buying value credited. */
export const SUPPLY_SETTLES = ['swap', 'credit'] as const;
export type SupplySettle = (typeof SUPPLY_SETTLES)[number];

export const SUPPLY_REASONS = ['damaged', 'expired'] as const;
export type SupplyReason = (typeof SUPPLY_REASONS)[number];

export const SUPPLY_STATUSES = ['placed', 'accepted', 'dispatched', 'delivered', 'rejected', 'cancelled'] as const;
export type SupplyStatus = (typeof SUPPLY_STATUSES)[number];

export type SupplyPayStatus = 'unpaid' | 'paid' | 'none';
/** credit_note: return credit covered the whole order. */
export type SupplyPayMode = 'upi' | 'cash' | 'credit_note';

export interface SupplyItem {
  id: Uuid;
  shop_product_id: Uuid;
  product_id: Uuid;
  name: string;
  qty: number;
  unit: Unit;
  unit_cost_paise: number;
  mrp_paise: number;
  amount_paise: number;
  reason: SupplyReason | null;
}

export interface SupplyOrder {
  id: Uuid;
  order_no: number;
  /** "SO-00042": unique, shown to both sides. */
  order_ref: string;
  shop_id: Uuid;
  distributor_id: Uuid;
  kind: SupplyKind;
  settle: SupplySettle | null;
  status: SupplyStatus;
  eta: string | null;
  total_paise: number;
  pay_status: SupplyPayStatus;
  payment_mode: SupplyPayMode | null;
  credit_used_paise: number;
  paid_at: string | null;
  note: string | null;
  reject_reason: string | null;
  created_at: string;
  accepted_at: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  closed_at: string | null;
  items: SupplyItem[];
}
