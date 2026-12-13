// Request/response contract for the `voice` Edge Function (implementation_plan.md §2.1).
import { z } from 'zod';

import { BillNoSchema, IdSchema, IntentSchema, IsoDateSchema } from './intents.ts';
import { LANGUAGES, STOCK_BANDS, UNITS } from './types.ts';

export const VoiceModeSchema = z.enum(['owner', 'customer']);
export type VoiceMode = z.infer<typeof VoiceModeSchema>;

/** Owner: which screen the speech came from. 'scan' = the "Scan item" camera sheet is open (stock
 *  intake only: the server never returns a bill intent, see voice/scan.ts). 'supply' = the Supply
 *  screen (distributor orders, 0023: quantity lines and "send" only, voice/supply.ts). Absent = the
 *  counter. */
export const VoiceScreenModeSchema = z.enum(['counter', 'scan', 'supply']);

export const VoiceContextSchema = z.object({
  /** Scan-fix: 'scan' while the camera sheet is open. Older servers ignore it (the schema is not strict). */
  mode: VoiceScreenModeSchema.optional(),
  /**
   * Scan to bill: what the open scan sheet is for. 'stock' (Stock -> Scan item): receive stock, as
   * before. 'bill' (the counter's camera button): add the scanned item to a bill, only by its
   * barcode (voice/scan-bill.ts). Absent = 'stock'. Sent only with mode 'scan'; lenient (a bad value
   * is ignored, never a 400); older servers ignore it. Its presence also tells the server the app
   * can open an empty new-item card (add_product with name '').
   */
  scan_target: z.enum(['bill', 'stock']).optional().catch(undefined),
  /**
   * When the app last loaded its catalogue, added an item or changed a rate (epoch ms, device clock).
   * The function re-reads the shop's catalogue when its cached copy is older, so an item added seconds
   * ago can be billed at once (voice/catalogue-cache.ts). Optional and lenient: absent or malformed =
   * the plain 60 s cache; older servers ignore it.
   */
  catalogue_changed_at: z.number().int().positive().optional().catch(undefined),
  /** Owner mode: the sticky bill, or null when none is active. */
  active_bill: BillNoSchema.nullable().optional(),
  open_bills: z.array(BillNoSchema).default([]),
  /** Short summary of lines on open bills, so "Surf hatao" / "last wala" can resolve. */
  bill_lines: z
    .array(
      z.object({
        bill_no: BillNoSchema,
        lines: z.array(z.object({ shop_product_id: IdSchema, name: z.string(), qty: z.number() })),
      }),
    )
    .optional(),
  /**
   * Owner, round 4: what the previous voice command did, so a follow-up such as "onnu 50 rs" (price of
   * that one item) can resolve. items: the lines it touched; shop_product_id is absent for a pending
   * add_product that has no id yet.
   */
  last_action: z
    .object({
      type: z.enum(['add_items', 'receive_stock', 'add_product']),
      items: z.array(z.object({ shop_product_id: IdSchema.optional(), name: z.string() })).max(20),
    })
    .optional(),
  /**
   * Scan follow-up: the question on screen in the scan sheet, so a spoken answer ("twenty five", "the
   * first one", "Britannia Milk Bikis") finishes it instead of being read as a new sentence. Sent only
   * with mode 'scan'. qty_for: "How many came in?" for one item is open. which: the first open
   * receive_stock question ("Which one did you mean?" / "Which item is it?") with its chips in order.
   * Optional and lenient: a malformed value is ignored, never a 400; older servers ignore it.
   */
  pending: z
    .object({
      // Scan to bill: gtin = the item's own barcode (re-checked by the server), bill_no = the bill
      // the "How many?" question was about.
      qty_for: z
        .object({ shop_product_id: IdSchema, gtin: z.string().max(32).optional(), expiry: IsoDateSchema.nullable().optional(), bill_no: BillNoSchema.optional() })
        .optional(),
      which: z
        .object({
          options: z.array(IdSchema).min(1).max(5),
          qty: z.number().positive().optional(),
          gtin: z.string().max(32).optional(),
          expiry: IsoDateSchema.nullable().optional(),
        })
        .optional(),
    })
    .optional()
    .catch(undefined),
  /**
   * Owner, voice new item: the new-item confirm card is open and the app asked for one of its fields
   * ("What is its name?" / "How many came in?" / "What is the price of one?"). The next sentence
   * answers it (voice/new-item.ts resolveNewItemAnswer): the reply is an add_product carrying only
   * what was said, merged into the card by the app. `card: true` alone (no ask) tells the server
   * this app can open an empty new-item card at the counter. Lenient: a bad value is ignored, never
   * a 400; older servers ignore it.
   *
   * `values`: the open card's CURRENT values (typed edits included; a pack only with its unit). With
   * it the server can read a sentence that says several values at once ("Hundred grams pack each
   * cost rupees ten, totally ten quantity") as one merged card with the same barcode
   * (new-item.ts resolveCardUpdate). Every field optional and lenient (a bad field is dropped).
   */
  new_item: z
    .object({
      card: z.literal(true).optional().catch(undefined),
      ask: z.enum(['name', 'qty', 'price']).optional().catch(undefined),
      values: z
        .object({
          name: z.string().max(200).optional().catch(undefined),
          brand: z.string().max(200).nullable().optional().catch(undefined),
          pack_size: z.number().positive().max(100_000).nullable().optional().catch(undefined),
          unit: z.enum(UNITS).nullable().optional().catch(undefined),
          is_loose: z.boolean().optional().catch(undefined),
          price_paise: z.number().int().min(0).max(10_000_000).nullable().optional().catch(undefined),
          mrp_paise: z.number().int().min(0).max(10_000_000).nullable().optional().catch(undefined),
          qty: z.number().min(0).max(100_000).nullable().optional().catch(undefined),
          expiry: IsoDateSchema.nullable().optional().catch(undefined),
          gtin: z.string().max(32).optional().catch(undefined),
        })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
  /** Customer mode: current cart. */
  cart: z.array(z.object({ shop_product_id: IdSchema, name: z.string(), qty: z.number() })).optional(),
});
export type VoiceContext = z.infer<typeof VoiceContextSchema>;
/** The open new-item card's values (context.new_item.values). */
export type NewItemCardValues = NonNullable<NonNullable<VoiceContext['new_item']>['values']>;

/** Round 4: largest photo accepted with a voice request (decoded bytes, after client downscale). */
export const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;

/** Strips an optional "data:image/jpeg;base64," prefix. */
export function stripDataUrl(b64: string): string {
  return b64.replace(/^data:[^;,]+;base64,/, '');
}

/** Decoded size of a base64 string, without decoding it. */
export function base64ByteLength(b64: string): number {
  const s = stripDataUrl(b64).replace(/\s+/g, '');
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return Math.floor((s.length * 3) / 4) - pad;
}

export const VoiceRequestSchema = z
  .object({
    /** Base64 of a 16 kHz mono WAV. Exactly one of audio_base64 / text. */
    audio_base64: z.string().min(1).optional(),
    audio_mime: z.literal('audio/wav').optional(),
    /** Typed fallback and e2e tests: skips speech-to-text. */
    text: z.string().min(1).max(500).optional(),
    mode: VoiceModeSchema,
    shop_id: IdSchema,
    language_hint: z.enum(LANGUAGES).optional(),
    /**
     * Round 4 integration: the language the reply should be written in (the owner's chosen UI
     * language). Echo text and clarification questions use it; speech is still parsed in whatever
     * language was spoken. Absent: the reply follows the detected language, as before.
     */
    ui_language: z.enum(LANGUAGES).optional(),
    /** Round 4: the caller's local date ('YYYY-MM-DD'), for spoken expiry dates. Default: today in IST. */
    today: IsoDateSchema.optional(),
    /**
     * Round 4: a photo of the item (base64 JPEG, <= 1.5 MB decoded, long side <= 1280 px), sent with
     * audio or text. Read only when the owner receives / adds "idha" / "this" without naming it.
     */
    image_base64: z
      .string()
      .min(1)
      .refine((b) => base64ByteLength(b) <= MAX_IMAGE_BYTES, { message: 'image_too_large: image must be at most 1.5 MB' })
      .refine((b) => stripDataUrl(b).startsWith('/9j/'), { message: 'image must be a base64 JPEG' })
      .optional(),
    image_mime: z.literal('image/jpeg').optional(),
    /**
     * Finale: a barcode the camera read (EAN-13 / EAN-8 / UPC-A / UPC-E, digits). The server checks
     * the check digit and ignores an invalid one; it only ever selects an item of this shop.
     */
    barcode: z.string().max(32).optional(),
    context: VoiceContextSchema.default({ open_bills: [] }),
  })
  .refine((r) => Boolean(r.audio_base64) !== Boolean(r.text), {
    message: 'Send exactly one of audio_base64 or text',
  });
export type VoiceRequest = z.input<typeof VoiceRequestSchema>;
export type ParsedVoiceRequest = z.output<typeof VoiceRequestSchema>;

export const SubstituteSchema = z.object({
  shop_product_id: IdSchema,
  name: z.string(),
  price_paise: z.number().int(),
  price_diff_paise: z.number().int(),
  stock_band: z.enum(STOCK_BANDS),
});
export type Substitute = z.infer<typeof SubstituteSchema>;

export const StockAnswerSchema = z.object({
  shop_product_id: IdSchema,
  name: z.string(),
  price_paise: z.number().int(),
  stock_band: z.enum(STOCK_BANDS),
  substitutes: z.array(SubstituteSchema).max(3),
});
export type StockAnswer = z.infer<typeof StockAnswerSchema>;

/** Owner only: the exact stock of one item ("Surf evlo irukku?"). Customers get bands, never this. */
export const StockCountSchema = z.object({
  shop_product_id: IdSchema,
  /** Display label with the pack size, e.g. "Surf Excel 500 g". */
  name: z.string(),
  /** Packs, or kg / l for loose goods. May be negative (stock is allowed to go below zero). */
  stock: z.number(),
  unit: z.enum(UNITS),
  reorder_level: z.number(),
  stock_band: z.enum(STOCK_BANDS),
});
export type StockCount = z.infer<typeof StockCountSchema>;

/** Owner: an item whose stock expires soon (answer to query_expiring, from the get_expiring RPC, migration 0016). */
export const ExpiringItemSchema = z.object({
  shop_product_id: IdSchema,
  name: z.string(),
  /** How much has passed (expired) or reaches this date (0021); the whole stock before 0021. */
  qty: z.number(),
  /** kg / l for loose goods, pcs for packs. */
  unit: z.enum(UNITS).optional(),
  expiry: IsoDateSchema,
  days_left: z.number().int(),
});
export type ExpiringItem = z.infer<typeof ExpiringItemSchema>;

export const TimingsSchema = z.object({
  stt_ms: z.number().optional(),
  catalogue_ms: z.number().optional(),
  match_ms: z.number().optional(),
  llm_ms: z.number().optional(),
  /** Round 4: the photo read (0 when no photo was read). */
  vision_ms: z.number().optional(),
  /** Finale: the request's barcode named an item of this shop (the photo was not read). */
  barcode_hit: z.boolean().optional(),
  total_ms: z.number(),
});
export type Timings = z.infer<typeof TimingsSchema>;

export const VoiceResponseSchema = z.object({
  /** The transcript exactly as heard (speech-to-text output, or the typed text). Show this one. */
  transcript: z.string(),
  /** The text that was actually segmented, present only when the pre-normaliser changed something. */
  normalised_transcript: z.string().optional(),
  /** Language reported by speech-to-text, if known. */
  language: z.string().nullable().optional(),
  intents: z.array(IntentSchema),
  /** Short spoken confirmation, e.g. "Bill 1, 3 items, ₹412". */
  echo_text: z.string(),
  /** Language echo_text and clarification questions are written in (speak them in it). */
  reply_language: z.enum(LANGUAGES).optional(),
  /**
   * Answers to query_stock. `stock_answers` (customer) is always an array when `resolved` is present;
   * `stock_counts` (owner, exact numbers) is present only in owner mode.
   */
  resolved: z
    .object({
      stock_answers: z.array(StockAnswerSchema),
      stock_counts: z.array(StockCountSchema).optional(),
      /** Owner query_expiring: present when the get_expiring RPC answered (may be empty). */
      expiring: z.array(ExpiringItemSchema).optional(),
    })
    .optional(),
  /** OpenRouter model actually used; null when the deterministic fast path answered. */
  model: z.string().nullable(),
  fast_path: z.boolean(),
  timings: TimingsSchema,
  /** Present only on the Wave 0 stub. */
  stub: z.boolean().optional(),
});
export type VoiceResponse = z.infer<typeof VoiceResponseSchema>;

export const VoiceErrorSchema = z.object({
  error: z.object({
    code: z.enum(['bad_request', 'unauthorized', 'forbidden', 'stt_failed', 'llm_failed', 'internal']),
    message: z.string(),
  }),
});
export type VoiceError = z.infer<typeof VoiceErrorSchema>;
