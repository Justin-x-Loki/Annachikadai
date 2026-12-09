// Voice intents (implementation_plan.md §2.2). The LLM only *proposes* these;
// validate.ts checks every product id against the candidates it was offered.
import { z } from 'zod';

import { PAYMENT_MODES, UNITS } from './types.ts';

export const BillNoSchema = z.number().int().min(1).max(5);
export const IdSchema = z.string().min(1);
export const ConfidenceSchema = z.number().min(0).max(1);

/** Below this, a line is added with a "?" marker and choice chips. */
export const LOW_CONFIDENCE = 0.75;

export const IntentItemSchema = z.object({
  shop_product_id: IdSchema,
  qty: z.number().positive(),
  unit: z.enum(UNITS),
  spoken: z.string(),
  confidence: ConfidenceSchema,
});
export type IntentItem = z.infer<typeof IntentItemSchema>;

export const ChoiceSchema = z.object({ shop_product_id: IdSchema, label: z.string() });
export type Choice = z.infer<typeof ChoiceSchema>;

export const SwitchBillIntent = z.object({
  type: z.literal('switch_bill'),
  bill_no: BillNoSchema,
});

export const AddItemsIntent = z.object({
  type: z.literal('add_items'),
  /** Omitted = the active (sticky) bill. Ignored in customer mode (adds to cart). */
  bill_no: BillNoSchema.optional(),
  items: z.array(IntentItemSchema).min(1),
  /** Alternatives for uncertain items, keyed by the chosen shop_product_id. */
  alternatives: z.record(IdSchema, z.array(ChoiceSchema)).optional(),
});

export const RemoveItemIntent = z.object({
  type: z.literal('remove_item'),
  bill_no: BillNoSchema.optional(),
  target: z.union([IdSchema, z.literal('last')]),
});

export const SetQtyIntent = z.object({
  type: z.literal('set_qty'),
  bill_no: BillNoSchema.optional(),
  shop_product_id: IdSchema,
  qty: z.number().positive(),
});

export const CloseBillIntent = z.object({
  type: z.literal('close_bill'),
  bill_no: BillNoSchema.optional(),
});

export const CancelBillIntent = z.object({
  type: z.literal('cancel_bill'),
  bill_no: BillNoSchema,
});

/** A customer order code: exactly four digits, kept as a string ("0421"). */
export const OrderCodeSchema = z.string().regex(/^\d{4}$/);

export const MarkOrderReadyIntent = z.object({
  type: z.literal('mark_order_ready'),
  order_code: OrderCodeSchema,
});

/**
 * Owner: the customer is at the counter for order NNNN ("4821 pickup", "bill 4821", "order 4821
 * kudunga"). The client completes the pickup and loads the order into a bill.
 */
export const PickupOrderIntent = z.object({
  type: z.literal('pickup_order'),
  order_code: OrderCodeSchema,
});

/**
 * Owner: payment for the bill that was just closed ("cash", "UPI vandhachu", "kadan", "paid").
 * `mode_inferred` is true when the speaker did not name a mode ("paid", "payment done"): the server
 * then sends 'upi' (the close sheet shows the UPI QR) and the client may prefer its own default.
 */
export const MarkPaidIntent = z.object({
  type: z.literal('mark_paid'),
  mode: z.enum(PAYMENT_MODES),
  mode_inferred: z.boolean().optional(),
});

/**
 * Customer: availability / price of 1 to 5 items; answered in `resolved.stock_answers` (bands only).
 * Owner: "Surf evlo irukku?"; answered with the exact count in `resolved.stock_counts`. In owner
 * mode `shop_product_id` is always set and equals `shop_product_ids[0]`; the other ids are the
 * remaining packs of an ambiguous product ("Surf" = 500 g and 1 kg), each with its own count.
 */
export const QueryStockIntent = z.object({
  type: z.literal('query_stock'),
  shop_product_ids: z.array(IdSchema).min(1).max(5),
  shop_product_id: IdSchema.optional(),
});

export const ReceiveStockItemSchema = z.object({
  shop_product_id: IdSchema,
  /** Packs, or kg / l for loose goods: the same unit the shop's stock is kept in. */
  qty: z.number().positive(),
});
export type ReceiveStockItem = z.infer<typeof ReceiveStockItemSchema>;

/** Owner: goods arrived ("maal aaya, pathu Surf", "stock vandhachu 5 Fortune"). The client writes the receipt. */
export const ReceiveStockIntent = z.object({
  type: z.literal('receive_stock'),
  items: z.array(ReceiveStockItemSchema).min(1),
});

/** Owner: play ("briefing", "inniku enna", "aaj ka hisaab") or stop ("stop", "chup") the spoken briefing. */
export const BriefingIntent = z.object({
  type: z.literal('briefing'),
  action: z.enum(['play', 'stop']),
});

export const PlaceOrderIntent = z.object({
  type: z.literal('place_order'),
});

export const AskClarificationIntent = z.object({
  type: z.literal('ask_clarification'),
  question: z.string(),
  options: z.array(ChoiceSchema).max(5),
  spoken_phrase: z.string(),
  /** What to do with the option the user picks. 'query_stock' / 'receive_stock' are owner-only. */
  then: z.enum(['add_items', 'set_qty', 'query_stock', 'receive_stock']),
  /** Quantity heard, if any, applied once the user picks an option. */
  qty: z.number().positive().optional(),
  bill_no: BillNoSchema.optional(),
});

export const IntentSchema = z.discriminatedUnion('type', [
  SwitchBillIntent,
  AddItemsIntent,
  RemoveItemIntent,
  SetQtyIntent,
  CloseBillIntent,
  CancelBillIntent,
  MarkOrderReadyIntent,
  PickupOrderIntent,
  MarkPaidIntent,
  QueryStockIntent,
  ReceiveStockIntent,
  BriefingIntent,
  PlaceOrderIntent,
  AskClarificationIntent,
]);
export type Intent = z.infer<typeof IntentSchema>;
export type IntentType = Intent['type'];

export const OWNER_INTENTS = [
  'switch_bill',
  'add_items',
  'remove_item',
  'set_qty',
  'close_bill',
  'cancel_bill',
  'mark_order_ready',
  'pickup_order',
  'mark_paid',
  'query_stock',
  'receive_stock',
  'briefing',
  'ask_clarification',
] as const satisfies readonly IntentType[];

export const CUSTOMER_INTENTS = [
  'add_items',
  'remove_item',
  'set_qty',
  'query_stock',
  'place_order',
  'ask_clarification',
] as const satisfies readonly IntentType[];

export type IntentOf<T extends IntentType> = Extract<Intent, { type: T }>;
