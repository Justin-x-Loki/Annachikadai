// Round 4 stage 3: camera + voice ("idha add panniko, pathu vandhu iruku load la").
// When the owner receives / adds an item named only by "idha" / "ye" / "this" (or not named at all)
// and the request carries a photo, a vision model reads the pack through the same OpenRouter client
// (one attempt of 6 s + one fallback). Its answer is only a reading: the shop catalogue is matched
// with the ordinary matcher, so no product id ever comes from the model.
//   locked match >= 0.85   -> the segment becomes a normal receipt of that item (qty from speech, default 1)
//   otherwise              -> the segment becomes an add_product prefilled from the photo, with near matches
//   unreadable / failure   -> the segment stays deictic: validate.ts asks the owner to say the item name
import { z } from 'zod';

import { IsoDateSchema, PriceSchema } from '../contracts/intents.ts';
import { UNITS, type CatalogueItem, type Unit } from '../contracts/types.ts';
import { labelOf, matchSegment } from '../lang/match.ts';
import { parseChunk } from '../lang/normalise.ts';
import { callLlm, LlmError, type GenericTool } from './llm.ts';
import type { ShopLang } from './segments.ts';
import type { CandidateLine, ItemSegmentInfo, SegmentInfo } from './types.ts';
import { EXISTING_MATCH_SCORE } from './validate.ts';

export const VISION_TIMEOUT_MS = 6_000;
export const DEFAULT_VISION_MODEL = 'anthropic/claude-haiku-5.5';
/** Below this the reading is treated as unreadable. */
export const MIN_VISION_CONFIDENCE = 0.4;

/** Vision model first, then the shared fallback list (LLM_FALLBACK_MODELS). callLlm uses the first two. */
export function parseVisionModels(primary: string | undefined, fallbacks: string | undefined): string[] {
  const list = [primary || DEFAULT_VISION_MODEL, ...(fallbacks ?? '').split(',')].map((s) => s.trim()).filter(Boolean);
  return [...new Set(list)];
}

/** What the model must report (strict; validated again with zod). Money in paise. */
export const VisionReadSchema = z.object({
  name: z.string().max(120),
  brand: z.string().max(60).nullable(),
  pack_size: z.number().positive().nullable(),
  unit: z.enum(UNITS).nullable(),
  is_loose: z.boolean(),
  mrp_paise: PriceSchema.nullable(),
  expiry: IsoDateSchema.nullable(),
  confidence: z.number().min(0).max(1),
});
export type VisionRead = z.infer<typeof VisionReadSchema>;

export const VISION_TOOL: GenericTool = {
  type: 'function',
  function: {
    name: 'report_product',
    description: 'Report the one retail product shown in the photo, exactly as printed on the pack.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'brand', 'pack_size', 'unit', 'is_loose', 'mrp_paise', 'expiry', 'confidence'],
      properties: {
        name: { type: 'string', description: 'Product name as printed, with the brand, without the pack size, e.g. "Surf Excel Easy Wash". "" if unreadable.' },
        brand: { type: ['string', 'null'] },
        pack_size: { type: ['number', 'null'], description: 'Net quantity number, e.g. 500 for "500 g".' },
        unit: { type: ['string', 'null'], enum: [...UNITS, null] },
        is_loose: { type: 'boolean', description: 'True only for unpacked goods sold by weight.' },
        mrp_paise: { type: ['integer', 'null'], description: 'Printed MRP in paise (₹10 = 1000). null if not visible.' },
        expiry: { type: ['string', 'null'], description: 'Expiry / best before as YYYY-MM-DD; for "best before N months from manufacture" compute it. null if not visible.' },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
      },
    },
  },
};

export function visionSystemPrompt(today: string): string {
  return [
    'You read product packs photographed at an Indian kirana shop counter. Answer only with the report_product tool.',
    'Read what is printed: brand, product name, net quantity (pack_size + unit: g, kg, ml, l, or pcs), MRP in paise, expiry.',
    `Today is ${today}. Expiry: use the printed "expiry" / "use by" / "best before" date; for "best before N months from packing" add N months to the packed date.`,
    'If the photo shows no readable product, return name "" and confidence 0. Never guess a product that is not visible.',
  ].join('\n');
}

export interface VisionOutcome {
  status: 'skipped' | 'matched' | 'new_product' | 'unreadable' | 'failed';
  read?: VisionRead;
  model?: string;
  ms: number;
  attempts?: { model: string; ok: boolean; reason?: string }[];
  /** The id of the stocked item when status is 'matched'. */
  shop_product_id?: string;
}

/**
 * A printed expiry the model read, kept only when it is a real calendar date from today up to five
 * years ahead. A matched photo becomes a stock receipt that is written at once (Undo only), so a
 * misread date ("2027-02-30" would fail the whole receipt in Postgres; a packing date read as the
 * expiry would mark fresh stock as expired) is dropped rather than written.
 */
export function plausibleExpiry(iso: string | null | undefined, today: string): string | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (iso < today) return null;
  const max = `${Number(today.slice(0, 4)) + 5}${today.slice(4)}`;
  return iso > max ? null : iso;
}

/** The segment the photo is for: a receipt / new product named only by "this", or by nothing. */
export function photoSegment(segments: readonly SegmentInfo[]): ItemSegmentInfo | null {
  for (const s of segments) {
    if (s.type !== 'item') continue;
    if (s.role === 'receive_stock' && (s.deictic || !s.product_phrase)) return s;
    if (s.role === 'add_product' && (s.deictic || !s.new_product?.name)) return s;
  }
  return null;
}

const base = (v: number, u: Unit): number => (u === 'kg' || u === 'l' ? v * 1000 : v);

/** Matcher phrase for a reading: "<brand> <name> <size> <unit>", brand once. */
export function readingPhrase(r: VisionRead): string {
  const name = r.brand && !r.name.toLowerCase().includes(r.brand.toLowerCase()) ? `${r.brand} ${r.name}` : r.name;
  const size = r.pack_size !== null && r.unit && r.unit !== 'pcs' ? ` ${r.pack_size} ${r.unit}` : '';
  return `${name}${size}`.trim();
}

/** Candidates for a reading; a different pack size never locks ("Good Day 200 g" is not the 100 g pack). */
export function matchReading(r: VisionRead, shop: ShopLang): CandidateLine[] {
  const chunk = parseChunk(readingPhrase(r));
  return matchSegment(chunk, shop.catalogue, shop.aliases, { limit: 5 }).flatMap((c) => {
    const item = shop.byId.get(c.shop_product_id) as CatalogueItem | undefined;
    if (!item) return [];
    const line: CandidateLine = { ...c, qty: 1, unit: item.is_loose ? item.unit : 'pcs', price_paise: item.price_paise };
    if (r.pack_size !== null && r.unit && (item.pack_size === null || base(item.pack_size, item.unit) !== base(r.pack_size, r.unit))) delete line.locked;
    return [line];
  });
}

/**
 * Reads the photo and rewrites the photo segment in place (see file header). Never throws: any failure
 * leaves the segment as it was, so the owner is asked for the item name.
 */
export async function resolvePhoto(args: {
  segments: SegmentInfo[];
  imageBase64: string;
  shop: ShopLang;
  apiKey: string;
  models: readonly string[];
  today: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  askQty?: boolean;
}): Promise<VisionOutcome> {
  const seg = photoSegment(args.segments);
  if (!seg) return { status: 'skipped', ms: 0 };
  const t0 = performance.now();
  const ms = (): number => Math.round(performance.now() - t0);
  let read: VisionRead;
  let model: string;
  let attempts: VisionOutcome['attempts'];
  try {
    const res = await callLlm(
      { apiKey: args.apiKey, models: args.models, fetchImpl: args.fetchImpl, timeoutMs: args.timeoutMs ?? VISION_TIMEOUT_MS },
      {
        system: visionSystemPrompt(args.today),
        user: [
          { type: 'text', text: 'What product is this? Report it with report_product.' },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${args.imageBase64}` } },
        ],
        tools: [VISION_TOOL],
        toolChoice: { type: 'function', function: { name: 'report_product' } },
      },
    );
    attempts = res.attempts;
    model = res.model;
    const call = res.calls.find((c) => c.name === 'report_product' && c.parsed);
    const parsed = VisionReadSchema.safeParse(call?.args);
    if (!parsed.success) return { status: 'unreadable', ms: ms(), model, attempts };
    read = parsed.data;
  } catch (e) {
    return { status: 'failed', ms: ms(), attempts: e instanceof LlmError ? [{ model: args.models[0] ?? '', ok: false, reason: e.message }] : undefined };
  }
  if (!read.name.trim() || read.confidence < MIN_VISION_CONFIDENCE) return { status: 'unreadable', read, ms: ms(), model, attempts };
  const r = applyReading({ segments: args.segments, seg, read, shop: args.shop, today: args.today, allowLock: true, askQty: args.askQty });
  return { status: r.status, read, ms: ms(), model, attempts, ...(r.shop_product_id ? { shop_product_id: r.shop_product_id } : {}) };
}

/** The quantity actually spoken for the photo segment ("pathu" = 10), or null when none / doubtful. */
function heardQtyOf(seg: ItemSegmentInfo): number | null {
  if (seg.qty_doubt) return null;
  return seg.new_product?.qty ?? (seg.quantity.explicit && !seg.qty_suspect ? seg.quantity.value : null);
}

/** The spoken quantity of the photo segment: "pathu" = 10, nothing said = 1. */
function spokenQtyOf(seg: ItemSegmentInfo): number {
  return heardQtyOf(seg) ?? 1;
}

/**
 * Turns the photo segment into a receipt of `item` (quantity, expiry and price from speech). Used by
 * a locked photo match and by a barcode that names an item of this shop.
 */
export function lockToItem(
  segments: SegmentInfo[],
  seg: ItemSegmentInfo,
  item: CatalogueItem,
  opts: { phrase: string; expiry?: string; candidate?: CandidateLine; askQty?: boolean },
): void {
  // Scan-fix: in the scan sheet nothing spoken (or a doubtful number) is NOT 1: the owner is asked.
  const heard = heardQtyOf(seg);
  const ask = opts.askQty === true && heard === null;
  const spokenQty = heard ?? 1;
  const qty = item.is_loose ? spokenQty : Math.max(1, Math.round(spokenQty));
  const spokenPrice = seg.new_product?.price_paise ?? null;
  const candidate: CandidateLine = opts.candidate ?? {
    shop_product_id: item.shop_product_id,
    product_id: item.product_id,
    label: labelOf(item),
    score: 1,
    source: 'alias_exact',
    locked: true,
    in_stock: item.stock > 0,
    qty,
    unit: item.is_loose ? item.unit : 'pcs',
    price_paise: item.price_paise,
  };
  const patch: Partial<ItemSegmentInfo> = {
    role: 'receive_stock',
    product_phrase: opts.phrase,
    quantity: { value: qty, unit: null, explicit: !ask },
    candidates: [{ ...candidate, qty }],
    ...(opts.expiry ? { expiry: opts.expiry } : {}),
  };
  Object.assign(seg, patch);
  delete seg.deictic;
  delete seg.qty_suspect;
  delete seg.weak;
  delete seg.new_product;
  // A price spoken with a new-item phrasing ("pudhu item idha, anju rubai") still applies.
  if (spokenPrice !== null) {
    const at = segments.indexOf(seg);
    segments.splice(at + 1, 0, {
      type: 'item', index: seg.index, raw: seg.raw, quantity: seg.quantity, size_hint: null, product_phrase: '', candidates: [], role: 'set_price', price_paise: spokenPrice,
    });
  }
}

/**
 * Applies a reading of the pack (from the vision model, or a barcode database) to the photo segment:
 * a locked catalogue match (only when `allowLock`) becomes a receipt, anything else an add_product
 * prefilled from the reading with the near matches as alternatives.
 */
export function applyReading(args: {
  segments: SegmentInfo[];
  seg: ItemSegmentInfo;
  read: VisionRead;
  shop: ShopLang;
  today: string;
  allowLock: boolean;
  /** Scan-fix: a locked match with no spoken quantity asks "How many came in?" instead of 1. */
  askQty?: boolean;
}): { status: 'matched' | 'new_product'; shop_product_id?: string } {
  const { seg, read } = args;
  const spokenQty = spokenQtyOf(seg);
  const expiry = seg.expiry ?? plausibleExpiry(read.expiry, args.today) ?? undefined;
  const candidates = matchReading(read, args.shop);
  const best = candidates[0];
  const locked = args.allowLock && best && best.locked && best.score >= EXISTING_MATCH_SCORE ? best : null;
  const spokenPrice = seg.new_product?.price_paise ?? null;

  if (locked) {
    const item = args.shop.byId.get(locked.shop_product_id) as CatalogueItem;
    lockToItem(args.segments, seg, item, { phrase: readingPhrase(read), candidate: locked, askQty: args.askQty, ...(expiry ? { expiry } : {}) });
    return { status: 'matched', shop_product_id: locked.shop_product_id };
  }

  delete seg.deictic;
  Object.assign(seg, {
    role: 'add_product',
    product_phrase: readingPhrase(read),
    candidates: args.allowLock ? candidates : candidates.map(({ locked: _l, ...c }) => c),
    new_product: {
      name: read.name.trim(),
      brand: read.brand,
      pack_size: read.is_loose ? null : read.pack_size,
      unit: read.unit,
      is_loose: read.is_loose,
      price_paise: spokenPrice,
      mrp_paise: read.mrp_paise,
      qty: spokenQty,
      source: 'image',
    },
    ...(expiry ? { expiry } : {}),
  });
  return { status: 'new_product' };
}
