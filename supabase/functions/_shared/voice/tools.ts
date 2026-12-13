// One OpenAI-style function tool per intent allowed in the mode. JSON schemas are generated from the
// zod contracts (zod 4 z.toJSONSchema), so the tool arguments can never drift from the intent types.
// The tool name IS the intent `type`; the LLM never sends `type` itself.
import { z } from 'zod';

import {
  AddItemsIntent,
  AddProductIntent,
  NavigateIntent,
  QueryExpiringIntent,
  SetPriceIntent,
  AskClarificationIntent,
  BriefingIntent,
  CancelBillIntent,
  CloseBillIntent,
  CUSTOMER_INTENTS,
  MarkOrderReadyIntent,
  MarkPaidIntent,
  OWNER_INTENTS,
  PickupOrderIntent,
  PlaceOrderIntent,
  QueryStockIntent,
  ReceiveStockIntent,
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

/** What the model may call. bill_total comes from the segmenter only. */
export type ToolIntentType = Exclude<IntentType, 'bill_total'>;

// Argument schemas: the intent schema minus `type` (and minus fields only the server computes).
const ARG_SCHEMAS: Record<ToolIntentType, z.ZodType> = {
  switch_bill: SwitchBillIntent.omit({ type: true }),
  add_items: AddItemsIntent.omit({ type: true, alternatives: true }),
  remove_item: RemoveItemIntent.omit({ type: true }),
  set_qty: SetQtyIntent.omit({ type: true }),
  close_bill: CloseBillIntent.omit({ type: true }),
  cancel_bill: CancelBillIntent.omit({ type: true }),
  mark_order_ready: MarkOrderReadyIntent.omit({ type: true }),
  pickup_order: PickupOrderIntent.omit({ type: true }),
  mark_paid: MarkPaidIntent.omit({ type: true, mode_inferred: true }),
  query_stock: QueryStockIntent.omit({ type: true, shop_product_id: true }),
  receive_stock: ReceiveStockIntent.omit({ type: true }),
  briefing: BriefingIntent.omit({ type: true }),
  place_order: PlaceOrderIntent.omit({ type: true }),
  ask_clarification: AskClarificationIntent.omit({ type: true }),
  set_price: SetPriceIntent.omit({ type: true, needs_confirm: true }),
  add_product: AddProductIntent.omit({ type: true, needs_confirm: true, alternatives: true, source: true }).extend({ name: z.string().min(1).max(120) }),
  navigate: NavigateIntent.omit({ type: true }),
  query_expiring: QueryExpiringIntent.omit({ type: true }),
};

const DESCRIPTIONS: Record<ToolIntentType, string> = {
  switch_bill: 'The speaker named a bill number ("Bill 2", "bill rendu") and nothing else for it. Makes it the active bill.',
  add_items:
    'Add items to the active bill (owner) or the cart (customer). One call per run of items that share a bill. ' +
    'Use ONLY shop_product_id values from the candidate lists. qty/unit: use the "qty" shown on the chosen candidate unless the speaker clearly said otherwise.',
  remove_item: 'Remove a line ("Surf hatao"). target = a shop_product_id already on the bill/cart, or "last" for the last line.',
  set_qty: 'Change the quantity of a line already on the bill/cart ("sugar moonu kilo aakku"). qty is the NEW total.',
  close_bill: 'Close a bill ("Bill 1 close", "total karo"). Omit bill_no for the active bill.',
  cancel_bill: 'Cancel a bill ("Bill 2 cancel").',
  mark_order_ready: 'Mark a customer order ready by its 4-digit code ("4821 ready", "order 4 8 2 1 ready" = code "4821").',
  pickup_order:
    'The customer has come to collect order NNNN ("4821 pickup", "bill 4821", "order 4821 kudunga", "order 4821 de do"). order_code = the four digits as a string.',
  mark_paid: 'Payment received for the bill just closed. mode: "cash", "upi" ("UPI vandhachu", "GPay", "paid") or "credit" ("kadan", "udhaar", "khata").',
  query_stock:
    'Customer: asks if items are available or what they cost ("Fortune oil irukka? How much?"). ' +
    'Owner: asks how many are left in stock ("Surf evlo irukku?", "Surf kitna bacha?", "how many Surf"). 1 to 5 candidate ids. Never add the item to a bill for a question.',
  receive_stock:
    'Goods arrived and go INTO stock, not onto a bill ("maal aaya, pathu Surf", "10 Surf aaya", "stock vandhachu 5 Fortune"). ' +
    'items: candidate ids with the quantity received (packs, or kg / l for loose goods).',
  briefing: 'Play ("briefing", "inniku enna", "aaj ka hisaab") or stop ("stop", "chup") the spoken daily briefing.',
  place_order: 'The customer wants to place / confirm the order ("order pannunga", "place order"). Takes no arguments.',
  ask_clarification:
    'No usable guess at all. Ask ONE short question with up to 5 options from the candidates. ' +
    'spoken_phrase = the words the speaker used for the unclear item; then = what to do after they pick (add_items or set_qty); qty = quantity heard, if any.',
  set_price:
    'Owner changes the shop rate of ONE candidate item ("Surf rate 62", "Parle-G vilai pathu rubai", "sugar ka rate 46 karo"). ' +
    'price_paise = rupees x 100 (per pack, or per kg / l for loose goods). Never for a customer asking a price.',
  add_product:
    'Owner adds an item the shop does NOT stock yet and no candidate fits ("pudhu item add pannu: Tiger biscuit, anju rubai, irupadhu packet"). ' +
    'name as spoken; price_paise = rupees x 100; qty = packs arriving. The app always asks the owner to confirm.',
  navigate: 'Owner asks to open a screen: "stock kaattu" -> stock, "orders dikhao" -> orders, "open settings" -> settings, "bill screen" -> counter.',
  query_expiring: 'Owner asks what is expiring soon ("enna expire aagudhu", "kya expire ho raha hai", "what is expiring"). No arguments.',
};

function schemaOf(type: ToolIntentType): Record<string, unknown> {
  const json = z.toJSONSchema(ARG_SCHEMAS[type], { target: 'draft-7', io: 'input' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export function intentTypesFor(mode: VoiceMode): readonly ToolIntentType[] {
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
