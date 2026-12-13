// Language-core contract (implementation_plan.md §2.1 steps 3–5, task 1C).
// Produced by _shared/lang/*, consumed by the voice pipeline (2A) and the fast path (3B).
// Pure types only: runs in Deno, Metro and Vitest.
import type { BillNo, Language, PaymentMode, Unit, Uuid } from './types.ts';

/** Relative size words: "chhota"/"chinna" = smallest pack, "bada"/"periya" = largest. */
export type SizeHint = 'smallest' | 'largest';

/** A quantity found in a spoken chunk, e.g. "rendu kilo" → { value: 2, unit: 'kg' }. */
export interface ParsedQuantity {
  /** Numeric amount (2, 0.5, 1.5 …). */
  value: number;
  /** Unit if one was spoken ("kilo" → kg, "packet" → pcs); null for a bare count ("teen Maggi"). */
  unit: Unit | null;
  /** True when the number was actually spoken; false when defaulted to 1. */
  explicit: boolean;
}

/**
 * One item chunk after normalisation, e.g. "rendu kilo sakkarai" →
 * { raw: 'rendu kilo sakkarai', normalised: '2 kg sakkarai', product_phrase: 'sakkarai',
 *   quantity: { value: 2, unit: 'kg', explicit: true }, size_hint: null, pack_size: null }
 */
export interface ItemChunk {
  raw: string;
  /** Lowercased, fillers stripped, number words → digits, units canonical. */
  normalised: string;
  /** The words that name the product (quantity / unit / size words removed). */
  product_phrase: string;
  quantity: ParsedQuantity;
  size_hint: SizeHint | null;
  /** A pack size spoken with the product, e.g. "Fortune oil one litre" → { value: 1, unit: 'l' }. */
  pack_size: { value: number; unit: Unit } | null;
  /** Best-effort language guess for the chunk, if any marker words were seen. */
  language: Language | null;
}

/** Bill / order commands recognised deterministically by segment.ts. */
export type Command =
  | { kind: 'switch_bill'; bill_no: BillNo }
  | { kind: 'close_bill'; bill_no: BillNo | null }
  | { kind: 'cancel_bill'; bill_no: BillNo | null }
  /** Owner: "last item cancel", "kadaisi item venaam", "adha venaam": the bill's last line. */
  | { kind: 'remove_last'; bill_no: BillNo | null }
  /** Owner: a remove word with nothing clear to remove ("cancel", "ellaam venaam"): ask, change nothing. */
  | { kind: 'remove_unclear' }
  | { kind: 'order_ready'; order_code: string }
  | { kind: 'order_pickup'; order_code: string }
  /** `inferred`: the speaker said only "paid" / "payment done", no mode. */
  | { kind: 'mark_paid'; mode: PaymentMode; inferred: boolean }
  | { kind: 'briefing'; action: 'play' | 'stop' }
  /** Round 4 (owner): "stock kaattu", "orders dikhao", "open settings", "bill screen". */
  | { kind: 'navigate'; screen: 'counter' | 'orders' | 'stock' | 'settings' | 'supply' }
  /** Round 4 (owner): "enna expire aagudhu", "kya expire ho raha hai", "what is expiring". */
  | { kind: 'query_expiring' }
  /** "Bill 1 total evlo" (read only; null = the active bill). */
  | { kind: 'bill_total'; bill_no: BillNo | null };

/**
 * What an item chunk is for, when the words around it say so (owner mode only; ignored for customers):
 *  - stock_query:   "Surf evlo irukku?", "Surf kitna bacha?", "how many Surf"
 *  - receive_stock: "maal aaya, pathu Surf", "10 Surf aaya", "stock vandhachu 5 Fortune"
 *  - remove:        "Maggi venaam", "Surf remove pannu", "Parle-G cancel": take that line off the bill
 * Absent = an ordinary item to add to the bill / cart.
 */
export type ItemRole = 'stock_query' | 'receive_stock' | 'set_price' | 'add_product' | 'remove';

/**
 * Round 4: a new item as spoken ("pudhu item add pannu: Tiger biscuit, anju rubai, irupadhu packet").
 * Money in paise; null = not said.
 */
export interface NewProductDraft {
  /** Name words as spoken ("Tiger biscuit"); '' when only "idha" / "this" was said. */
  name: string;
  pack_size: number | null;
  unit: Unit | null;
  is_loose: boolean;
  price_paise: number | null;
  mrp_paise: number | null;
  qty: number | null;
  /** Set when the details were read from a photo (round 4 stage 3). */
  brand?: string | null;
  source?: 'voice' | 'image';
  /** Finale: the barcode seen with the photo (canonical digits). */
  gtin?: string;
}

/** An utterance split in spoken order. */
export type Segment =
  | { type: 'command'; raw: string; command: Command }
  | {
      type: 'item';
      raw: string;
      chunk: ItemChunk;
      role?: ItemRole;
      /** role 'set_price': the rate heard, in paise. An empty product_phrase means "the last item". */
      price_paise?: number;
      /** receive_stock / add_product: expiry heard ('YYYY-MM-DD'). */
      expiry?: string;
      /** role 'add_product': the details heard. */
      new_product?: NewProductDraft;
      /** receive_stock / add_product: only "idha" / "ye" / "this" named the product (camera path). */
      deictic?: boolean;
      /** role 'remove': the bill named with it ("Bill 2 Maggi cancel"); absent = the active bill. */
      bill_no?: BillNo;
    };

export type MatchSource = 'alias_exact' | 'alias_prefix' | 'fuzzy';

/** A catalogue item the matcher proposes for one item chunk. Sorted best first, max 5. */
export interface Candidate {
  shop_product_id: Uuid;
  product_id: Uuid;
  /** Display label, e.g. "Surf Excel 500 g". */
  label: string;
  /** 0..1. ≥ 0.75 (LOW_CONFIDENCE) means "confident enough to add without a '?'". */
  score: number;
  source: MatchSource;
  /** The alias phrase that hit, for alias sources. */
  alias?: string;
  /**
   * True when the matcher settled on this item by itself: one exact alias, or a family narrowed by a
   * spoken size / pack size. The deterministic fast path needs `locked` and score >= 0.9.
   */
  locked?: boolean;
  in_stock: boolean;
}
