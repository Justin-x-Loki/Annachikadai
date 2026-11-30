// One OpenAI-style function tool per intent allowed in the mode. JSON schemas are generated from the
// zod contracts (zod 4 z.toJSONSchema), so the tool arguments can never drift from the intent types.
// The tool name IS the intent `type`; the LLM never sends `type` itself.
import { z } from 'zod';

import {
  AddItemsIntent,
  AskClarificationIntent,
  CancelBillIntent,
  CloseBillIntent,
  CUSTOMER_INTENTS,
  MarkOrderReadyIntent,
  OWNER_INTENTS,
  PlaceOrderIntent,
  QueryStockIntent,
  RemoveItemIntent,
  SetQtyIntent,
  SwitchBillIntent,
  type IntentType,
} from '../contracts/intents.ts';
import type { VoiceMode } from '../contracts/voice.ts';

export interface ToolDef {
  type: 'function';
  function: { name: IntentType; description: string; parameters: Record<string, unknown> };
}

// Argument schemas: the intent schema minus `type` (and minus fields only the server computes).
const ARG_SCHEMAS: Record<IntentType, z.ZodType> = {
  switch_bill: SwitchBillIntent.omit({ type: true }),
  add_items: AddItemsIntent.omit({ type: true, alternatives: true }),
  remove_item: RemoveItemIntent.omit({ type: true }),
  set_qty: SetQtyIntent.omit({ type: true }),
  close_bill: CloseBillIntent.omit({ type: true }),
  cancel_bill: CancelBillIntent.omit({ type: true }),
  mark_order_ready: MarkOrderReadyIntent.omit({ type: true }),
  query_stock: QueryStockIntent.omit({ type: true }),
  place_order: PlaceOrderIntent.omit({ type: true }),
  ask_clarification: AskClarificationIntent.omit({ type: true }),
};

const DESCRIPTIONS: Record<IntentType, string> = {
  switch_bill: 'The speaker named a bill number ("Bill 2", "bill rendu") and nothing else for it. Makes it the active bill.',
  add_items:
    'Add items to the active bill (owner) or the cart (customer). One call per run of items that share a bill. ' +
    'Use ONLY shop_product_id values from the candidate lists. qty/unit: use the "qty" shown on the chosen candidate unless the speaker clearly said otherwise.',
  remove_item: 'Remove a line ("Surf hatao"). target = a shop_product_id already on the bill/cart, or "last" for the last line.',
  set_qty: 'Change the quantity of a line already on the bill/cart ("sugar moonu kilo aakku"). qty is the NEW total.',
  close_bill: 'Close a bill ("Bill 1 close", "total karo"). Omit bill_no for the active bill.',
  cancel_bill: 'Cancel a bill ("Bill 2 cancel").',
  mark_order_ready: 'Mark a customer order ready by its 4-digit code ("4821 ready").',
  query_stock: 'The customer asks if items are available or what they cost ("Fortune oil irukka? How much?"). 1 to 5 candidate ids.',
  place_order: 'The customer wants to place / confirm the order ("order pannunga", "place order"). Takes no arguments.',
  ask_clarification:
    'No usable guess at all. Ask ONE short question with up to 5 options from the candidates. ' +
    'spoken_phrase = the words the speaker used for the unclear item; then = what to do after they pick (add_items or set_qty); qty = quantity heard, if any.',
};

function schemaOf(type: IntentType): Record<string, unknown> {
  const json = z.toJSONSchema(ARG_SCHEMAS[type], { target: 'draft-7', io: 'input' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export function intentTypesFor(mode: VoiceMode): readonly IntentType[] {
  return mode === 'owner' ? OWNER_INTENTS : CUSTOMER_INTENTS;
}

const memo = new Map<VoiceMode, ToolDef[]>();

export function toolsFor(mode: VoiceMode): ToolDef[] {
  let tools = memo.get(mode);
  if (!tools) {
    tools = intentTypesFor(mode).map((name) => ({
      type: 'function' as const,
      function: { name, description: DESCRIPTIONS[name], parameters: schemaOf(name) },
    }));
    memo.set(mode, tools);
  }
  return tools;
}
