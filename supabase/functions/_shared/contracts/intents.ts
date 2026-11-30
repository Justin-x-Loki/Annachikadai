// Voice intents (implementation_plan.md §2.2). The LLM only *proposes* these;
// validate.ts checks every product id against the candidates it was offered.
import { z } from 'zod';

import { UNITS } from './types.ts';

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

export const MarkOrderReadyIntent = z.object({
  type: z.literal('mark_order_ready'),
  order_code: z.string().regex(/^\d{4}$/),
});

export const QueryStockIntent = z.object({
  type: z.literal('query_stock'),
  shop_product_ids: z.array(IdSchema).min(1).max(5),
});

export const PlaceOrderIntent = z.object({
  type: z.literal('place_order'),
});

export const AskClarificationIntent = z.object({
  type: z.literal('ask_clarification'),
  question: z.string(),
  options: z.array(ChoiceSchema).max(5),
  spoken_phrase: z.string(),
  then: z.enum(['add_items', 'set_qty']),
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
  QueryStockIntent,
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
