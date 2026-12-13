// The voice pipeline (implementation_plan.md §2.1), runtime-agnostic: voice/index.ts passes in the
// caller-scoped supabase client and env values, so everything here runs in Deno and Vitest.
//   profile + STT + catalogue (parallel) -> prenormalise -> segment -> match -> LLM -> validate -> echo / stock answers.
// The raw transcript is what the response and voice_events carry; the pre-normalised text is what gets segmented.
import type { SupabaseClient } from '@supabase/supabase-js';

import { normalizeGtin } from '../barcode.ts';
import type { CatalogueItem, Language } from '../contracts/types.ts';
import type { Intent } from '../contracts/intents.ts';
import {
  base64ByteLength,
  ExpiringItemSchema,
  MAX_IMAGE_BYTES,
  stripDataUrl,
  type ExpiringItem,
  type ParsedVoiceRequest,
  type StockAnswer,
  type StockCount,
  type Substitute,
  type Timings,
  type VoiceError,
  type VoiceResponse,
} from '../contracts/voice.ts';
import { indiaToday } from '../lang/dates.ts';
import { labelOf } from '../lang/match.ts';
import { normaliseBillRefs } from '../lang/prenormalise.ts';
import { freshStock, stockBand, type DatedStock } from '../stock.ts';
import { loadCatalogue, peekCatalogue, findByGtin, shopProductSelect, toCatalogueItem, type ShopCatalogue, type ShopProductRow } from './catalogue-cache.ts';
import { buildEcho, clarifyText, languageOf } from './echo-text.ts';
import { cardAnswer, cardValuesOnly, resolveCardUpdate, resolveNewItem, resolveNewItemAnswer, detectNewItem } from './new-item.ts';
import { sameName } from './alt-rank.ts';
import { scanBillIntents, scanBillSafe } from './scan-bill.ts';
import { stripSendWords, supplyIntents } from './supply.ts';
import { applyScanBarcode, bindScanPrices, capScanQuestions, isScanChatter, extractOrdinal, prepareScan, scanIntents } from './scan.ts';
import { fastPathCalls, unsupportedKind, unsupportedReply } from './fastpath.ts';
import { callLlm, LlmError, type LlmResult } from './llm.ts';
import { systemPrompt, userPrompt } from './prompt.ts';
import { buildSegments, catalogueDigest } from './segments.ts';
import { buildKeyterms, isKeytermEcho, SttError, transcribe, type SttResult } from './stt.ts';
import { toolsFor } from './tools.ts';
import type { SegmentInfo } from './types.ts';
import { validateCalls } from './validate.ts';
import { barcodeLookupEnabled, LOW_VISION_CONFIDENCE, lookupBarcode } from './barcode-lookup.ts';
import { applyReading, lockToItem, parseVisionModels, photoSegment, resolvePhoto, type VisionOutcome, type VisionRead } from './vision.ts';

export class VoiceHttpError extends Error {
  constructor(
    public readonly code: VoiceError['error']['code'],
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'VoiceHttpError';
  }
}

export const STATUS_FOR: Record<VoiceError['error']['code'], number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  stt_failed: 502,
  llm_failed: 502,
  internal: 500,
};

export interface PipelineEnv {
  sarvamApiKey: string;
  openrouterApiKey: string;
  /** Primary model first, then fallbacks. */
  llmModels: readonly string[];
  /** Round 4: vision model first (LLM_VISION_MODEL), then fallbacks. Default: parseVisionModels(''). */
  visionModels?: readonly string[];
  /** Finale: function secret BARCODE_LOOKUP. 'openfoodfacts' enables the unknown-barcode lookup; anything else = off. */
  barcodeLookup?: string;
  fetchImpl?: typeof fetch;
}

/** The row for `voice_events` (the caller inserts it via waitUntil, through RLS). */
export interface VoiceEventRow {
  user_id: string;
  shop_id: string;
  mode: 'owner' | 'customer';
  transcript: string;
  intents: Intent[];
  confidence: number | null;
  latency_ms: number;
  timings: Timings;
  model: string | null;
  fast_path: boolean;
  /** Columns added by migration 0010 (all nullable). Deploy this function only after 0010. */
  raw_transcript: string;
  normalised_transcript: string | null;
  stt_ms: number | null;
  llm_ms: number | null;
  total_ms: number;
}

export interface PipelineResult {
  response: VoiceResponse;
  event: VoiceEventRow;
  /** Diagnostics for logs: validation notes, LLM attempts. */
  debug: {
    notes: string[];
    attempts: LlmResult['attempts'];
    cold_catalogue: boolean;
    /** The text that was segmented, and which pre-normaliser steps changed it. */
    normalised_transcript: string;
    prenormalise: string[];
    /** True when the catalogue digest was sent to the LLM (some segment was weak). */
    rescue: boolean;
    /** Round 4: what the photo read did. */
    vision?: Omit<VisionOutcome, 'ms'>;
    /** Finale: what the request's barcode did. */
    barcode?: { status: 'invalid' | 'unused' | 'hit' | 'unknown' | 'conflict'; gtin?: string; shop_product_id?: string; lookup?: 'used' | 'none'; new_item?: true };
    /** Scan-fix: the request came from the open "Scan item" sheet (context.mode 'scan'). */
    scan?: { dropped: string[]; target?: 'stock' | 'bill' | 'supply'; new_item?: 'empty' | 'llm' | 'fallback' };
  };
}

/** "link this barcode to X", "save the barcode for X", "connect barcode". */
const LINK_RE = /\b(?:link|linked|connect|attach|save|map)\b/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ms = (t0: number): number => Math.round(performance.now() - t0);

async function timed<T>(p: Promise<T>): Promise<{ value: T; ms: number }> {
  const t0 = performance.now();
  const value = await p;
  return { value, ms: ms(t0) };
}

export function parseModels(primary: string | undefined, fallbacks: string | undefined): string[] {
  const list = [primary || 'anthropic/claude-haiku-5.5', ...(fallbacks ?? '').split(',')].map((s) => s.trim()).filter(Boolean);
  return [...new Set(list)];
}

async function authorise(
  client: SupabaseClient,
  userId: string,
  req: ParsedVoiceRequest,
): Promise<void> {
  const { data, error } = await client.from('profiles').select('role, shop_id').eq('user_id', userId).maybeSingle();
  if (error) throw new VoiceHttpError('internal', `Profile lookup failed: ${error.message}`, 500);
  if (req.mode === 'owner' && !(data?.role === 'owner' && data.shop_id === req.shop_id)) {
    throw new VoiceHttpError('forbidden', 'Owner mode requires the owner of this shop', 403);
  }
}

/**
 * What can still be sold of these items (stock minus what is past its date, 0021). Best effort: on a
 * database without the expiry columns the plain stock counts.
 */
async function readFresh(client: SupabaseClient, shopId: string, ids: string[], today: string): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await client.from('shop_products').select('id, stock, expires_on, expiry_qty, next_expires_on').eq('shop_id', shopId).in('id', ids);
  if (error) return new Map();
  return new Map(((data ?? []) as unknown as (DatedStock & { id: string })[]).map((r) => [r.id, freshStock(r, today)]));
}

async function buildStockAnswers(
  client: SupabaseClient,
  shopId: string,
  ids: string[],
  cat: ShopCatalogue,
  today: string,
): Promise<StockAnswer[]> {
  // Stock must be fresh for customers: re-read these few rows instead of trusting the 60 s cache.
  const [{ data }, sellable] = await Promise.all([
    client.from('shop_products').select(shopProductSelect()).eq('shop_id', shopId).in('id', ids),
    readFresh(client, shopId, ids, today),
  ]);
  const fresh = new Map(
    ((data ?? []) as unknown as ShopProductRow[]).map((r) => toCatalogueItem(r)).filter((x) => x !== null).map((x) => [x.shop_product_id, x]),
  );
  return Promise.all(
    ids.map(async (id): Promise<StockAnswer | null> => {
      const item = fresh.get(id) ?? cat.byId.get(id);
      if (!item) return null;
      const band = stockBand(sellable.get(id) ?? item.stock, item.reorder_level);
      let substitutes: Substitute[] = [];
      if (band === 'out_of_stock') {
        const { data: subs, error } = await client.rpc('get_substitutes', { p_shop_product_id: id });
        if (!error && Array.isArray(subs)) {
          // Never a substitute that is itself only expired stock.
          const good = await readFresh(client, shopId, (subs as Substitute[]).map((s) => s.shop_product_id), today);
          substitutes = (subs as Substitute[]).filter((s) => (good.get(s.shop_product_id) ?? 1) > 0).slice(0, 3).map((s) => ({
            shop_product_id: s.shop_product_id,
            name: s.name,
            price_paise: s.price_paise,
            price_diff_paise: s.price_diff_paise,
            stock_band: s.stock_band,
          }));
        }
      }
      return { shop_product_id: id, name: item.name, price_paise: item.price_paise, stock_band: band, substitutes };
    }),
  ).then((all) => all.filter((x): x is StockAnswer => x !== null));
}

/** Owner only: exact counts, re-read so the answer is not up to 60 s stale. */
async function buildStockCounts(client: SupabaseClient, shopId: string, ids: string[], cat: ShopCatalogue): Promise<StockCount[]> {
  const { data } = await client.from('shop_products').select(shopProductSelect()).eq('shop_id', shopId).in('id', ids);
  const fresh = new Map(
    ((data ?? []) as unknown as ShopProductRow[]).map((r) => toCatalogueItem(r)).filter((x) => x !== null).map((x) => [x.shop_product_id, x]),
  );
  return ids.flatMap((id): StockCount[] => {
    const item = fresh.get(id) ?? cat.byId.get(id);
    if (!item) return [];
    return [
      {
        shop_product_id: id,
        name: labelOf(item),
        stock: item.stock,
        unit: item.is_loose ? item.unit : 'pcs',
        reorder_level: item.reorder_level,
        stock_band: stockBand(item.stock, item.reorder_level),
      },
    ];
  });
}

/** query_expiring reads this RPC (migration 0016, owner-checked, own shop). Missing or slow -> null,
 *  never an error. Its rows are `{ shop_product_id, name, stock, expires_on, days_left, ... }`;
 *  `fromExpiringRow` maps them onto the contract's `{ qty, expiry }` (older `{ qty, expiry }` rows
 *  are accepted too). */
export const EXPIRING_RPC = 'get_expiring';
export const EXPIRING_DAYS = 7;
const EXPIRING_TIMEOUT_MS = 2_000;

/** get_expiring row -> ExpiringItem shape (expires_on -> expiry). The quantity is what has expired,
 *  else what carries the nearest date (0021), else the whole stock (database without batches). */
export function fromExpiringRow(row: unknown): unknown {
  if (!row || typeof row !== 'object') return row;
  const r = row as Record<string, unknown>;
  return {
    shop_product_id: r.shop_product_id,
    name: r.name,
    qty: Number(r.qty ?? (Number(r.expired_qty ?? 0) > 0 ? r.expired_qty : (r.expiry_qty ?? r.stock))),
    ...(r.unit ? { unit: r.unit } : {}),
    expiry: r.expiry ?? r.expires_on,
    days_left: r.days_left,
  };
}

async function loadExpiring(client: SupabaseClient): Promise<ExpiringItem[] | null> {
  try {
    const call = Promise.resolve(client.rpc(EXPIRING_RPC, { p_days: EXPIRING_DAYS }));
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), EXPIRING_TIMEOUT_MS));
    const res = await Promise.race([call, timeout]);
    if (!res || res.error || !Array.isArray(res.data)) return null;
    return (res.data as unknown[]).flatMap((row) => {
      const p = ExpiringItemSchema.safeParse(fromExpiringRow(row));
      return p.success ? [p.data] : [];
    });
  } catch {
    return null;
  }
}

function meanConfidence(intents: readonly Intent[]): number | null {
  const c = intents.flatMap((i) => (i.type === 'add_items' ? i.items.map((x) => x.confidence) : []));
  return c.length ? Math.round((c.reduce((a, b) => a + b, 0) / c.length) * 1000) / 1000 : null;
}

export async function runPipeline(args: {
  client: SupabaseClient;
  userId: string;
  env: PipelineEnv;
  request: ParsedVoiceRequest;
  startedAt?: number;
}): Promise<PipelineResult> {
  const { client, userId, env, request: req } = args;
  const t0 = args.startedAt ?? performance.now();
  if (!UUID.test(req.shop_id)) throw new VoiceHttpError('bad_request', 'shop_id must be a UUID', 400);
  // Distributor mode (0023): the Supply screen never reads a photo.
  const imageBase64 = req.image_base64 && req.context.mode !== 'supply' ? stripDataUrl(req.image_base64) : null;
  if (imageBase64 && base64ByteLength(imageBase64) > MAX_IMAGE_BYTES) throw new VoiceHttpError('bad_request', 'image_too_large: image must be at most 1.5 MB', 400);

  // Cold-cache policy: STT does NOT wait for a cold catalogue (that would serialise the two slowest
  // calls). The command and hero keyterms need no catalogue, so they are sent on a cold isolate too;
  // the shop's brands are appended when the catalogue is already warm.
  const warm = peekCatalogue(req.shop_id);
  const profileP = authorise(client, userId, req);
  const catP = timed(loadCatalogue(client, req.shop_id, req.context.catalogue_changed_at));
  const sttP: Promise<{ value: SttResult; ms: number } | null> = req.audio_base64
    ? timed(
        transcribe({
          audioBase64: req.audio_base64,
          apiKey: env.sarvamApiKey,
          keyterms: buildKeyterms(warm?.brands ?? []),
          fetchImpl: env.fetchImpl,
        }),
      )
    : Promise.resolve(null);
  // Never leave a dangling rejection if authorisation fails first.
  catP.catch(() => undefined);
  sttP.catch(() => undefined);

  await profileP;
  let cat: { value: ShopCatalogue; ms: number };
  let stt: { value: SttResult; ms: number } | null;
  try {
    [cat, stt] = await Promise.all([catP, sttP]);
  } catch (e) {
    if (e instanceof SttError) throw new VoiceHttpError('stt_failed', e.message, 502);
    throw new VoiceHttpError('internal', `Catalogue load failed: ${e instanceof Error ? e.message : String(e)}`, 500);
  }
  let shop = cat.value;
  if (shop.catalogue.length === 0) throw new VoiceHttpError('bad_request', 'Unknown shop or empty catalogue', 400);

  // stt_ms / llm_ms / total_ms are always present (0 = that stage did not run), so voice_events.timings
  // can be compared across the fast path and the LLM path without null handling.
  const timings: Timings = { total_ms: 0, stt_ms: stt ? stt.ms : 0, llm_ms: 0, catalogue_ms: cat.ms };
  const transcript = (req.text ?? stt?.value.transcript ?? '').trim();

  /** Stock answers, echo, response and event row: the same for every path. */
  async function finish(f: {
    intents: Intent[];
    notes: string[];
    normalised: string;
    prenormalise: string[];
    model: string | null;
    fastPath: boolean;
    attempts: LlmResult['attempts'];
    rescue: boolean;
    barcode: PipelineResult['debug']['barcode'];
    scanDebug: PipelineResult['debug']['scan'];
    vision: PipelineResult['debug']['vision'];
    replyLanguage: Language;
  }): Promise<PipelineResult> {
    const { normalised, replyLanguage } = f;
    let intents = f.intents;
    // Expiry changes, damage, discounts, offers ("Maggi expire aagiduchu", "naalu Maggi damage",
    // "2 vaangina 1 free"): never a bill line, counter or scan. The line is dropped for one honest
    // question; receipts with an expiry and expiring-list questions are not bill lines and stay.
    const unsupported = req.mode === 'owner' ? unsupportedKind(transcript) : null;
    if (unsupported && intents.some((i) => i.type === 'add_items' || (i.type === 'ask_clarification' && i.then === 'add_items'))) {
      f.notes.push(`unsupported by voice (${unsupported}): bill lines dropped`);
      intents = [
        ...intents.filter((i) => i.type !== 'add_items' && !(i.type === 'ask_clarification' && i.then === 'add_items')),
        { type: 'ask_clarification', question: clarifyText(replyLanguage, unsupported === 'expiry' ? 'voice_expiry' : 'voice_offer'), options: [], spoken_phrase: transcript, then: 'add_items' },
      ];
    }
    // ---- customer query_stock
    let stockAnswers: StockAnswer[] = [];
    if (req.mode === 'customer') {
      const ids = [...new Set(intents.flatMap((i) => (i.type === 'query_stock' ? i.shop_product_ids : [])))];
      if (ids.length) stockAnswers = await buildStockAnswers(client, req.shop_id, ids, shop, today);
    }

    // ---- owner query_stock: the exact count (authorise() has already checked this is the shop's owner)
    let stockCounts: StockCount[] = [];
    if (req.mode === 'owner') {
      const ids = [...new Set(intents.flatMap((i) => (i.type === 'query_stock' ? i.shop_product_ids : [])))];
      if (ids.length) stockCounts = await buildStockCounts(client, req.shop_id, ids, shop);
    }

    // ---- owner query_expiring
    let expiring: ExpiringItem[] | null | undefined;
    if (req.mode === 'owner' && intents.some((i) => i.type === 'query_expiring')) expiring = await loadExpiring(client);

    const echo = buildEcho({ mode: req.mode, language: replyLanguage, intents, byId: shop.byId, context: req.context, stockAnswers, stockCounts, expiring, today });
    timings.total_ms = ms(t0);
    const model = f.model;
    const response: VoiceResponse = {
      transcript,
      ...(normalised !== transcript ? { normalised_transcript: normalised } : {}),
      language: stt?.value.language ?? null,
      intents,
      echo_text: echo,
      reply_language: replyLanguage,
      ...(stockAnswers.length || stockCounts.length || expiring
        ? {
            resolved: {
              stock_answers: stockAnswers,
              ...(req.mode === 'owner' ? { stock_counts: stockCounts } : {}),
              ...(expiring ? { expiring } : {}),
            },
          }
        : {}),
      model,
      fast_path: f.fastPath,
      timings,
    };
    return {
      response,
      event: {
        user_id: userId,
        shop_id: req.shop_id,
        mode: req.mode,
        transcript,
        intents,
        confidence: meanConfidence(intents),
        latency_ms: timings.total_ms,
        timings,
        model,
        fast_path: f.fastPath,
        raw_transcript: transcript,
        normalised_transcript: normalised !== transcript ? normalised : null,
        stt_ms: timings.stt_ms ?? null,
        llm_ms: timings.llm_ms ?? null,
        total_ms: timings.total_ms,
      },
      debug: {
        notes: f.notes,
        attempts: f.attempts,
        cold_catalogue: !warm,
        normalised_transcript: normalised,
        prenormalise: f.prenormalise,
        rescue: f.rescue,
        ...(f.barcode ? { barcode: f.barcode } : {}),
        ...(f.scanDebug ? { scan: f.scanDebug } : {}),
        ...(f.vision ? { vision: f.vision } : {}),
      },
    };
    }


  // ---- lang core: prenormalise -> segment -> top-5 candidates per item segment
  const tMatch = performance.now();
  const today = req.today ?? indiaToday();
  // Scan-fix: speech from the open "Scan item" sheet is stock intake only (scan.ts).
  // Distributor mode (0023): the Supply screen reads like the scan sheet (quantity lines, no model),
  // without barcode / photo / new item / rate, and "send" ends the order (supply.ts).
  const supply = req.mode === 'owner' && req.context.mode === 'supply';
  const scan = req.mode === 'owner' && (req.context.mode === 'scan' || supply);
  const sent = supply ? stripSendWords(transcript) : { text: transcript, send: false };
  const gtin = req.mode === 'owner' && req.barcode && !supply ? normalizeGtin(req.barcode) : null;
  // Speech-to-text echoed our keyterm hints back ("Parle-G, Gold Winner, Idhayam, …"): nothing was said.
  const echoed = isKeytermEcho(transcript, [...buildKeyterms(warm?.brands ?? []), ...shop.brands]);
  // Scan follow-up: "the first one" picks a chip of the question on screen, it is never an item.
  // "rendavadhu bill" / "doosra bill" name a bill, not a chip: bill references are read first.
  const ord = scan && !echoed ? extractOrdinal(normaliseBillRefs(sent.text)) : { text: transcript, ordinal: null };
  const pending = scan ? req.context.pending : undefined;
  // Scan to bill: the sheet opened from the counter's camera. Only the barcode's item is ever added.
  const scanTarget = scan && !supply ? (req.context.scan_target ?? 'stock') : null;
  const earlyLanguage: Language = req.ui_language ?? languageOf(stt?.value.language) ?? req.language_hint ?? 'en';
  // Voice new item: a new-item card is open in the app (context.new_item: `ask` = the field the card
  // asked for by voice, `values` = the card's current values). Not in the bill sheet (no cards
  // there), not with a photo. In this order:
  //  - a clear bill command ("Bill 1 close", "Bill 1, oru Parle-G", "bill-la …") is read as usual and
  //    the card stays open in the app;
  //  - "seri" / "cancel" alone: nothing is read (the app confirms or closes the card itself);
  //  - "new item X" again: the same name fills the same card, another name starts a new card (the
  //    usual new-item path below), the card's barcode kept either way;
  //  - a bare answer to the card's question ("irupathu packet", "pathu rubai", "ten"; the name
  //    question: the whole sentence) is the fast, model-free answer (resolveNewItemAnswer): only the
  //    fields said, the app merges them;
  //  - a sentence of card values only, more than a bare answer ("Hundred grams pack each cost rupees
  //    ten rupees, totally ten quantity", "100 g", "expiry next month") fills the card through the
  //    new-item extraction (model with code checks, deterministic fallback): one merged add_product;
  //  - anything else is read as usual.
  const cardCtx = req.mode === 'owner' && !supply && !echoed && !imageBase64 && transcript && scanTarget !== 'bill' ? req.context.new_item : undefined;
  const cardOpen = cardCtx && (cardCtx.ask !== undefined || cardCtx.values !== undefined) ? cardCtx : undefined;
  const cardFresh = cardOpen ? detectNewItem(scan ? ord.text : transcript, { strict: !scan }) : null;
  const cardGtin = cardOpen?.values?.gtin ? normalizeGtin(cardOpen.values.gtin) : null;
  if (cardOpen && !/\b(?:bill|pill)\b/i.test(normaliseBillRefs(transcript))) {
    const llmCfg = { apiKey: env.openrouterApiKey, models: env.llmModels, fetchImpl: env.fetchImpl };
    const values = cardOpen.values ?? {};
    const known = (values.name ?? '').trim();
    // The barcode in view goes on a card that has none, only when no item of this shop has it.
    const viewGtin = !cardGtin && gtin && scan && !(await findByGtin(client, req.shop_id, gtin, shop)) ? gtin : null;
    const keepGtin = (i: Intent): Intent => (i.type === 'add_product' && (cardGtin ?? viewGtin) ? { ...i, gtin: (cardGtin ?? viewGtin) as string } : i);
    const reply = (intents: Intent[], notes: string[], r: { via: 'empty' | 'llm' | 'fallback'; llm: LlmResult | null } | null) => {
      timings.match_ms = ms(tMatch);
      timings.vision_ms = 0;
      return finish({
        intents,
        notes,
        normalised: transcript,
        prenormalise: [],
        model: r?.via === 'llm' ? (r.llm?.model ?? null) : null,
        fastPath: !r || r.llm === null,
        attempts: r?.llm?.attempts ?? [],
        rescue: false,
        barcode: req.barcode && !gtin ? { status: 'invalid' } : req.barcode && gtin ? { status: 'unused', gtin } : undefined,
        scanDebug: scan ? { dropped: [], target: 'stock', ...(r ? { new_item: r.via } : {}) } : undefined,
        vision: undefined,
        replyLanguage: earlyLanguage,
      });
    };
    const yn = cardAnswer(transcript);
    if (yn) return reply([], [`new item card: "${yn}" said, the app answers it`], null);
    let fill = false;
    if (cardFresh) {
      if (cardFresh.count === 1 && known) {
        const r = await resolveNewItem({ transcript: ord.text, rest: cardFresh.rest, shop, today, llm: llmCfg });
        timings.llm_ms = r.llm_ms;
        if (r.intent.name && !sameName(r.intent.name, known) && !sameName(known, r.intent.name)) {
          return reply([keepGtin(r.intent)], [...r.notes, `new item card: a different new item "${r.intent.name}" replaces "${known}"`], r);
        }
        fill = true; // the same item said again: its values fill the same card
      }
      // No name on the card yet, or several new items: the usual new-item path below.
    } else if (cardOpen.ask) {
      const r = await resolveNewItemAnswer({ ask: cardOpen.ask, transcript: ord.text, shop, today, llm: llmCfg });
      // Bare: only the asked kind of value (qty / price; the name question takes the whole sentence).
      const bare = r && r.intent.type === 'add_product' && (cardOpen.ask === 'name' || (!r.intent.pack_size && !r.intent.is_loose && !r.intent.mrp_paise && !r.intent.expiry));
      if (r && bare) {
        timings.llm_ms = r.llm_ms;
        return reply([keepGtin(r.intent)], r.notes, r);
      }
      fill = r !== null || cardValuesOnly(ord.text, today);
    } else {
      fill = cardValuesOnly(ord.text, today);
    }
    if (fill) {
      const r = await resolveCardUpdate({ transcript: ord.text, draft: values, shop, today, llm: llmCfg });
      timings.llm_ms = r.llm_ms;
      return reply([keepGtin(r.intent)], r.notes, r);
    }
    // Not an answer for the card: read as usual below (the card stays open in the app).
  }
  if (scanTarget === 'bill') {
    const r = await scanBillIntents({
      text: echoed ? '' : ord.text,
      gtin,
      context: req.context,
      shop,
      language: earlyLanguage,
      today,
      lookup: (g) => findByGtin(client, req.shop_id, g, shop),
    });
    timings.match_ms = ms(tMatch);
    timings.vision_ms = 0;
    timings.barcode_hit = r.barcode?.status === 'hit';
    const notes = [...r.notes];
    if (echoed) notes.push('stt: transcript is the keyterm hint list, treated as nothing heard');
    const barcode = req.barcode && !gtin ? { status: 'invalid' as const } : r.barcode;
    return finish({
      intents: scanBillSafe(r.intents, notes),
      notes,
      normalised: transcript,
      prenormalise: [],
      model: null,
      fastPath: true,
      attempts: [],
      rescue: false,
      barcode,
      scanDebug: { dropped: [], target: 'bill' },
      vision: undefined,
      replyLanguage: earlyLanguage,
    });
  }
  // Scan sheet, stock: "new item" anywhere in the sentence is ALWAYS a new-item card (new-item.ts),
  // whatever aliases match (bug 1: "britannia" -> Good Day turned a new item into a receipt).
  // Two or more new items in one sentence ("pudhu item A, …. pudhu item B, …") keep the segment
  // path (one add_product each, never turned into a receipt in scan mode: validate.ts).
  // The counter (no scan sheet): the same rule (new-item reply fix, case 3). "pudhu item Britannia
  // 50-50, …" is a new-item card, never a receipt / rate of whatever an alias names. Strict phrases
  // only ("new bill", "naya bill", "new customer", "pudhusa bill" stay counter chat); a photo keeps
  // the photo path (vision.ts reads the pack).
  const counterNew = req.mode === 'owner' && !scan && !echoed && !imageBase64 ? detectNewItem(transcript, { strict: true }) : null;
  const newItem = scanTarget === 'stock' && !echoed ? detectNewItem(ord.text) : counterNew;
  if (newItem && newItem.count === 1) {
    const r = await resolveNewItem({
      transcript: ord.text,
      rest: newItem.rest,
      shop,
      today,
      llm: { apiKey: env.openrouterApiKey, models: env.llmModels, fetchImpl: env.fetchImpl },
    });
    timings.match_ms = ms(tMatch);
    timings.vision_ms = 0;
    timings.llm_ms = r.llm_ms;
    const notes = [...r.notes];
    if (!scan) notes.push('counter: new item said, new-item card');
    let intent: Intent = r.intent;
    let barcode: PipelineResult['debug']['barcode'] = req.barcode && !gtin ? { status: 'invalid' } : undefined;
    if (r.intent.name === '' && req.context.scan_target === undefined && !req.context.new_item?.card) {
      // An older app needs a name on add_product: ask for it, as before.
      intent = { type: 'ask_clarification', question: clarifyText(earlyLanguage, 'name'), options: [], spoken_phrase: transcript, then: 'receive_stock' };
      notes.push('new item: no name and an older app, asked for the name');
    }
    // A new item said while a card with a barcode was open: the card's barcode goes with it.
    if (cardGtin && intent.type === 'add_product' && !intent.gtin) intent.gtin = cardGtin;
    if (gtin && !scan) {
      // The counter never attaches a barcode to a new item (unchanged).
      barcode = { status: 'unused', gtin };
    } else if (gtin) {
      // The barcode in view goes with the new item, server-set (never from the model), only when no
      // item of this shop has it.
      const owner = await findByGtin(client, req.shop_id, gtin, shop);
      if (owner) {
        notes.push(`barcode ${gtin}: belongs to ${owner.shop_product_id}, not attached`);
        barcode = { status: 'unused', gtin, shop_product_id: owner.shop_product_id };
      } else {
        if (intent.type === 'add_product') intent.gtin = gtin;
        else if (intent.type === 'ask_clarification') intent.gtin = gtin;
        barcode = { status: 'unknown', gtin, new_item: true };
        notes.push(`barcode ${gtin}: not linked in this shop, attached to new item "${r.intent.name}"`);
      }
    }
    return finish({
      intents: [intent],
      notes,
      normalised: transcript,
      prenormalise: [],
      model: r.via === 'llm' ? (r.llm?.model ?? null) : null,
      fastPath: r.llm === null && r.via === 'empty',
      attempts: r.llm?.attempts ?? [],
      rescue: false,
      barcode,
      scanDebug: scan ? { dropped: [], target: 'stock', new_item: r.via } : undefined,
      vision: undefined,
      replyLanguage: earlyLanguage,
    });
  }
  const built = buildSegments(echoed ? '' : ord.text, shop, { mode: req.mode, today, scan, billItemIds: (req.context.bill_lines ?? []).flatMap((b) => b.lines.map((l) => l.shop_product_id)) });
  const prep = scan ? prepareScan(built.segments, shop, { hasCamera: Boolean(imageBase64 || gtin), pending, ordinal: ord.ordinal }) : null;
  const segments: SegmentInfo[] = prep ? prep.segments : built.segments;
  const normalised = built.prenormalised.text;
  // Customers have no bills, stock counts or stock receipts: commands are dropped and item roles ignored.
  const usable: SegmentInfo[] =
    req.mode === 'owner'
      ? segments
      : segments.flatMap((s): SegmentInfo[] => {
          if (s.type !== 'item') return [];
          const { role: _role, ...plain } = s;
          return [plain];
        });
  timings.match_ms = ms(tMatch);

  const language: Language =
    languageOf(stt?.value.language) ?? req.language_hint ?? mostCommon(built.chunkLanguages) ?? 'en';
  // What the reply is written in: the owner's UI language when the client sent it.
  const replyLanguage: Language = req.ui_language ?? language;

  // ---- "Maggi expire aagiduchu", "Surf 5 rupees discount" at the counter: one fixed line, no model.
  // A bill named in the sentence still becomes the active one; nothing else is done.
  const cannot = req.mode === 'owner' && !scan ? unsupportedReply(transcript, usable) : null;
  if (cannot) {
    const bills = usable.filter((s) => s.type === 'command' && s.command.kind === 'switch_bill');
    const switched = bills.length ? validateCalls({ mode: req.mode, calls: [], segments: bills, context: req.context, language: replyLanguage, fallbackOptions: [] }).intents.map((p) => p.intent) : [];
    return finish({
      intents: [
        ...switched.filter((i) => i.type === 'switch_bill'),
        { type: 'ask_clarification', question: clarifyText(replyLanguage, cannot === 'expiry' ? 'voice_expiry' : 'voice_offer'), options: [], spoken_phrase: transcript, then: 'add_items' },
      ],
      notes: [`unsupported by voice (${cannot}): answered without the model`],
      normalised,
      prenormalise: built.prenormalised.changes,
      model: null,
      fastPath: true,
      attempts: [],
      rescue: false,
      barcode: req.barcode ? { status: gtin ? 'unused' : 'invalid', ...(gtin ? { gtin } : {}) } : undefined,
      scanDebug: undefined,
      vision: undefined,
      replyLanguage,
    });
  }

  // ---- barcode (owner only, finale): a barcode of an item THIS shop sells locks the photo segment
  // to that item and the photo is not read at all; an unknown barcode rides along with whatever the
  // photo path proposes, so confirming it teaches the catalogue.
  let vision: VisionOutcome | null = null;
  timings.vision_ms = 0;
  timings.barcode_hit = false;
  let barcodeDebug: PipelineResult['debug']['barcode'];
  if (req.mode === 'owner' && req.barcode && !gtin) barcodeDebug = { status: 'invalid' };
  const photoSeg = req.mode === 'owner' ? photoSegment(usable) : null;
  let barcodeItem: CatalogueItem | null = null;
  // Scan mode also checks a barcode against named products (agree -> that pack, disagree -> ask).
  const scanNamed = prep && !photoSeg && prep.namedReceipts.length > 0 ? prep.namedReceipts : null;
  if (gtin && !photoSeg && !scanNamed) barcodeDebug = { status: 'unused', gtin };
  let gtinLooked = false;
  if (gtin && (photoSeg || scanNamed)) {
    gtinLooked = true;
    barcodeItem = await findByGtin(client, req.shop_id, gtin, shop);
    if (barcodeItem) {
      if (!shop.byId.has(barcodeItem.shop_product_id)) {
        // Learned after the cached catalogue was loaded: add it to this request's copy for the echo.
        shop = { ...shop, catalogue: [...shop.catalogue, barcodeItem], byId: new Map(shop.byId).set(barcodeItem.shop_product_id, barcodeItem) };
      }
      if (photoSeg) {
        lockToItem(usable, photoSeg, barcodeItem, { phrase: labelOf(barcodeItem), askQty: scan, ...(photoSeg.expiry ? { expiry: photoSeg.expiry } : {}) });
        timings.barcode_hit = true;
        barcodeDebug = { status: 'hit', gtin, shop_product_id: barcodeItem.shop_product_id };
      } else if (scanNamed) {
        const r = applyScanBarcode(scanNamed, barcodeItem);
        timings.barcode_hit = r === 'agree';
        barcodeDebug = { status: r === 'agree' ? 'hit' : r, gtin, shop_product_id: barcodeItem.shop_product_id };
      }
    } else {
      barcodeDebug = { status: photoSeg ? 'unknown' : 'unused', gtin, ...(photoSeg ? { lookup: 'none' as const } : {}) };
    }
  }

  // ---- photo (owner only): "idha add panniko" + an image -> read the pack, match the catalogue.
  // The barcode database (if enabled) is asked at the same time and used only when the photo fails.
  const lookupP: Promise<VisionRead | null> =
    gtin && photoSeg && !barcodeItem && barcodeLookupEnabled(env.barcodeLookup)
      ? lookupBarcode(gtin, { mode: env.barcodeLookup, fetchImpl: env.fetchImpl })
      : Promise.resolve(null);
  if (req.mode === 'owner' && imageBase64 && !barcodeItem) {
    vision = await resolvePhoto({
      segments: usable,
      imageBase64,
      shop,
      apiKey: env.openrouterApiKey,
      models: env.visionModels ?? parseVisionModels(undefined, undefined),
      today,
      fetchImpl: env.fetchImpl,
      askQty: scan,
    });
    timings.vision_ms = vision.ms;
  }
  if (gtin && photoSeg && !barcodeItem) {
    const looked = await lookupP;
    const photoFailed = !vision || vision.status === 'unreadable' || vision.status === 'failed' || vision.status === 'skipped';
    const lowConfidence = vision?.status === 'new_product' && (vision.read?.confidence ?? 0) < LOW_VISION_CONFIDENCE;
    if (looked && (photoFailed || lowConfidence)) {
      // Prefill only: the name never locks a match, and add_product always needs a confirm.
      const read: VisionRead = lowConfidence && vision?.read
        ? { ...vision.read, name: looked.name, brand: looked.brand ?? vision.read.brand, pack_size: looked.pack_size ?? vision.read.pack_size, unit: looked.unit ?? vision.read.unit, is_loose: false }
        : looked;
      applyReading({ segments: usable, seg: photoSeg, read, shop, today, allowLock: false, askQty: scan });
      if (barcodeDebug) barcodeDebug.lookup = 'used';
    }
    if (photoSeg.role === 'add_product' && photoSeg.new_product) photoSeg.new_product.gtin = gtin;
  }

  if (scan) bindScanPrices(usable);

  // ---- LLM (skipped when there is nothing for it to decide)
  // A segment whose number cannot be a quantity ("4821") is never shown to the LLM: validate.ts asks about it.
  // Stock questions and stock receipts (item roles) are resolved by validate.ts without the LLM.
  // A bill item named only by "idhu" / "this" is asked about by validate.ts (nothing to match).
  const forLlm = usable.filter((s) => s.type !== 'item' || (!s.qty_suspect && !s.role && !s.deictic && !s.pack_doubt));
  // Deterministic fast path: every item locked by the matcher and nothing context-dependent said.
  // The words of a line being taken off ("last item cancel, oru Maggi") are settled already: they do
  // not make the rest of the sentence depend on the bill.
  const removing = usable.some((s) => (s.type === 'item' ? s.role === 'remove' : s.command.kind === 'remove_last' || s.command.kind === 'remove_unclear'));
  const openText = removing ? forLlm.filter((s) => s.type === 'item').map((s) => s.raw).join(' ') : normalised;
  const fastCalls = fastPathCalls(req.mode, openText, forLlm);
  // Scan mode never asks the text LLM: every item is a receipt / rate / new item, resolved by validate.ts.
  const needLlm = !scan && fastCalls === null && forLlm.some((s) => s.type === 'item');
  // Rescue path: only when a segment is weak does the request carry the catalogue digest.
  const digest = needLlm && forLlm.some((s) => s.type === 'item' && s.weak) ? catalogueDigest(shop.catalogue) : undefined;
  let llm: LlmResult | null = null;
  if (needLlm) {
    const tLlm = performance.now();
    try {
      llm = await callLlm(
        { apiKey: env.openrouterApiKey, models: env.llmModels, fetchImpl: env.fetchImpl },
        {
          system: systemPrompt(req.mode),
          user: userPrompt({ mode: req.mode, transcript: normalised, context: req.context, segments: forLlm, languageHint: req.language_hint, digest }),
          tools: toolsFor(req.mode),
        },
      );
    } catch (e) {
      if (e instanceof LlmError) throw new VoiceHttpError('llm_failed', e.message, 502);
      throw e;
    }
    timings.llm_ms = ms(tLlm);
  }

  // ---- validate
  const validated = validateCalls({
    mode: req.mode,
    calls: llm?.calls ?? fastCalls ?? [],
    segments: usable,
    context: req.context,
    language: replyLanguage,
    fallbackOptions: built.fallbackOptions,
    digest,
    brands: shop.brands,
    scan,
    transcript: normalised,
    isPacked: (id) => shop.byId.get(id)?.is_loose === false,
    // Two or more new items at the counter take the segment path: none becomes a receipt either.
    keepNewItems: counterNew !== null,
  });
  // Unknown barcode: whatever the photo segment became carries it, so the owner's confirm teaches
  // the catalogue (new item -> create_product p_gtin; existing item -> set_product_gtin).
  if (gtin && photoSeg && !barcodeItem) {
    for (const p of validated.intents) {
      if (p.position !== photoSeg.index) continue;
      const it = p.intent;
      if (it.type === 'add_product' && it.source === 'image') it.gtin = gtin;
      else if (it.type === 'ask_clarification' && it.then === 'receive_stock') it.gtin = gtin;
      else if (it.type === 'receive_stock') {
        for (const item of it.items) if (!shop.byId.get(item.shop_product_id)?.gtin) item.gtin = gtin;
      }
    }
  }
  // Scan follow-up: the barcode of the question this utterance answered rides on the receipt / the
  // question again, so the app's "save this barcode" still works (an item that has one keeps it).
  for (const p of validated.intents) {
    const seg = usable.find((x) => x.type === 'item' && x.index === p.position && x.pending_gtin);
    const g = seg && seg.type === 'item' && seg.pending_gtin ? normalizeGtin(seg.pending_gtin) : null;
    if (!g) continue;
    const it = p.intent;
    if (it.type === 'ask_clarification' && it.then === 'receive_stock') it.gtin ??= g;
    else if (it.type === 'receive_stock') {
      for (const item of it.items) if (!item.gtin && !shop.byId.get(item.shop_product_id)?.gtin) item.gtin = g;
    }
  }
  let intents = validated.intents.map((p) => p.intent);
  if (echoed) validated.notes.push('stt: transcript is the keyterm hint list, treated as nothing heard');
  if (scan) {
    intents = scanIntents(intents, validated.notes);
    // Nothing usable for stock intake (a bill command, noise): one short line, no chips.
    const onlyGeneric = intents.every((i) => i.type === 'ask_clarification' && !segments.some((s) => s.type === 'item' && s.role));
    if (intents.length === 0 || onlyGeneric) {
      intents = [{ type: 'ask_clarification', question: clarifyText(replyLanguage, 'scan_only'), options: [], spoken_phrase: transcript, then: 'receive_stock' }];
    }
    // Small talk (phone test: "Can you scan this barcode?", "Barcode."): no number, no product attempt,
    // nothing the camera named -> one hint, no chips. A product attempt heard badly keeps its chips.
    if (transcript && !echoed && !prep?.pending && (prep?.dropped.length ?? 0) === 0 && isScanChatter(segments, intents)) {
      validated.notes.push('scan: small talk, one hint');
      intents = [{ type: 'ask_clarification', question: clarifyText(replyLanguage, 'scan_hint'), options: [], spoken_phrase: transcript, then: 'receive_stock' }];
    }
    intents = capScanQuestions(intents, clarifyText(replyLanguage, 'scan_one'), transcript, validated.notes);
    // Reliability fix 3: "bill onnukku add pannippom" in the stock sheet is a bill request, never a
    // receipt: one line saying where bills are scanned, nothing written, no chips.
    // ("Bill 2" alone keeps the "scanning stock" line.)
    const saidMore = (prep?.segments ?? []).some((s) => s.type === 'item');
    if (scanTarget === 'stock' && prep?.dropped.includes('switch_bill') && saidMore && !intents.some((i) => i.type === 'add_product')) {
      validated.notes.push('scan: a bill was named in the stock sheet, nothing written');
      intents = [{ type: 'ask_clarification', question: clarifyText(replyLanguage, 'scan_stock_bill'), options: [], spoken_phrase: transcript, then: 'receive_stock' }];
    }
    // "link this barcode to Britannia 50-50" when the barcode is already that item's: say so, and ask
    // how many came in (the app shows the quantity chips).
    if (gtin && barcodeItem && LINK_RE.test(transcript)) {
      const only = intents.length === 1 ? intents[0] : undefined;
      if (only && only.type === 'ask_clarification' && only.then === 'receive_stock' && only.qty === undefined && only.options.length === 1 && only.options[0]?.shop_product_id === barcodeItem.shop_product_id) {
        only.question = clarifyText(replyLanguage, 'scan_linked');
        validated.notes.push(`scan: barcode ${gtin} already linked to ${barcodeItem.shop_product_id}`);
      }
    }
    if (prep?.pending) validated.notes.push(prep.pending);
    // Scan UX: a barcode in view that no item of THIS shop has goes with the one thing the owner
    // named, so confirming links it (server-set from the request's barcode only: the model never
    // supplies a gtin):
    //  - a product named as NEW ("pudhu item Britannia 50-50, pathu packet, pathu rubai"): the
    //    add_product carries it, the confirm card shows it and create_product saves it;
    //  - an existing item named ("pathu Tata salt"): the receipt carries it (the app offers "Save
    //    barcode for Tata salt"), or the "How many came in?" / "which one?" question does.
    // Only when exactly one target was named (two items in one sentence: ambiguous, none).
    if (gtin) {
      const adds = intents.filter((i): i is Extract<Intent, { type: 'add_product' }> => i.type === 'add_product');
      const received = intents.flatMap((i) => (i.type === 'receive_stock' ? i.items : []));
      const asked = intents.filter((i): i is Extract<Intent, { type: 'ask_clarification' }> => i.type === 'ask_clarification' && i.then === 'receive_stock' && i.options.length > 0);
      const targets = adds.length + received.length + asked.length;
      const already = [...adds, ...received, ...asked].some((x) => x.gtin);
      if (targets === 1 && !already) {
        const owner = gtinLooked ? barcodeItem : await findByGtin(client, req.shop_id, gtin, shop);
        if (owner) {
          validated.notes.push(`barcode ${gtin}: belongs to ${owner.shop_product_id}, not attached`);
        } else if (adds[0]) {
          adds[0].gtin = gtin;
          barcodeDebug = { ...(barcodeDebug ?? {}), status: 'unknown', gtin, new_item: true };
          validated.notes.push(`barcode ${gtin}: not linked in this shop, attached to new item "${adds[0].name}"`);
        } else if (received[0]) {
          // An item that already has another barcode is never offered this one.
          if (!shop.byId.get(received[0].shop_product_id)?.gtin) {
            received[0].gtin = gtin;
            barcodeDebug = { ...(barcodeDebug ?? {}), status: 'unknown', gtin };
          }
        } else if (asked[0]) {
          asked[0].gtin = gtin;
          barcodeDebug = { ...(barcodeDebug ?? {}), status: 'unknown', gtin };
        }
      } else if (targets > 1 && !already) {
        validated.notes.push(`barcode ${gtin}: ${targets} items named, not attached`);
      }
    }
  }

  if (supply) intents = supplyIntents(intents, replyLanguage, { send: sent.send, transcript }, validated.notes);

  return finish({
    intents,
    notes: validated.notes,
    normalised,
    prenormalise: built.prenormalised.changes,
    model: llm?.model ?? null,
    fastPath: !needLlm,
    attempts: llm?.attempts ?? [],
    rescue: digest !== undefined,
    barcode: barcodeDebug,
    scanDebug: prep ? { dropped: prep.dropped, ...(supply ? { target: 'supply' as const } : {}) } : undefined,
    vision: vision && vision.status !== 'skipped' ? { status: vision.status, read: vision.read, model: vision.model, attempts: vision.attempts, shop_product_id: vision.shop_product_id } : undefined,
    replyLanguage,
  });
}

function mostCommon<T>(xs: readonly T[]): T | null {
  const counts = new Map<T, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best: T | null = null;
  let n = 0;
  for (const [k, v] of counts) if (v > n) [best, n] = [k, v];
  return best;
}
