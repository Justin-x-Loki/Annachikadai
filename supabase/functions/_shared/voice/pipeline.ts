// The voice pipeline (implementation_plan.md §2.1), runtime-agnostic: voice/index.ts passes in the
// caller-scoped supabase client and env values, so everything here runs in Deno and Vitest.
//   profile + STT + catalogue (parallel) -> segment -> match -> LLM -> validate -> echo / stock answers.
import type { SupabaseClient } from '@supabase/supabase-js';

import type { Language } from '../contracts/types.ts';
import type { Intent } from '../contracts/intents.ts';
import {
  type ParsedVoiceRequest,
  type StockAnswer,
  type Substitute,
  type Timings,
  type VoiceError,
  type VoiceResponse,
} from '../contracts/voice.ts';
import { matchSegment, resolveLineQuantity } from '../lang/match.ts';
import { segmentUtterance } from '../lang/segment.ts';
import { stockBand } from '../stock.ts';
import { loadCatalogue, peekCatalogue, SHOP_PRODUCT_SELECT, toCatalogueItem, type ShopCatalogue, type ShopProductRow } from './catalogue-cache.ts';
import { buildEcho, languageOf } from './echo-text.ts';
import { callLlm, LlmError, type LlmResult } from './llm.ts';
import { systemPrompt, userPrompt } from './prompt.ts';
import { SttError, transcribe, type SttResult } from './stt.ts';
import { toolsFor } from './tools.ts';
import type { SegmentInfo } from './types.ts';
import { validateCalls } from './validate.ts';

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
}

export interface PipelineResult {
  response: VoiceResponse;
  event: VoiceEventRow;
  /** Diagnostics for logs: validation notes, LLM attempts. */
  debug: { notes: string[]; attempts: LlmResult['attempts']; cold_catalogue: boolean };
}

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

async function buildStockAnswers(
  client: SupabaseClient,
  shopId: string,
  ids: string[],
  cat: ShopCatalogue,
): Promise<StockAnswer[]> {
  // Stock must be fresh for customers: re-read these few rows instead of trusting the 60 s cache.
  const { data } = await client
    .from('shop_products')
    .select(SHOP_PRODUCT_SELECT)
    .eq('shop_id', shopId)
    .in('id', ids);
  const fresh = new Map(
    ((data ?? []) as ShopProductRow[]).map((r) => toCatalogueItem(r)).filter((x) => x !== null).map((x) => [x.shop_product_id, x]),
  );
  return Promise.all(
    ids.map(async (id): Promise<StockAnswer | null> => {
      const item = fresh.get(id) ?? cat.byId.get(id);
      if (!item) return null;
      const band = stockBand(item.stock, item.reorder_level);
      let substitutes: Substitute[] = [];
      if (band === 'out_of_stock') {
        const { data: subs, error } = await client.rpc('get_substitutes', { p_shop_product_id: id });
        if (!error && Array.isArray(subs)) {
          substitutes = (subs as Substitute[]).slice(0, 3).map((s) => ({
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

  // Cold-cache policy: Sarvam keyterms need the catalogue's brands. STT does NOT wait for a cold
  // catalogue (that would serialise the two slowest calls); on a cold isolate it runs without keyterms.
  const warm = peekCatalogue(req.shop_id);
  const profileP = authorise(client, userId, req);
  const catP = timed(loadCatalogue(client, req.shop_id));
  const sttP: Promise<{ value: SttResult; ms: number } | null> = req.audio_base64
    ? timed(
        transcribe({
          audioBase64: req.audio_base64,
          apiKey: env.sarvamApiKey,
          keyterms: warm?.brands.slice(0, 50),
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
  const shop = cat.value;
  if (shop.catalogue.length === 0) throw new VoiceHttpError('bad_request', 'Unknown shop or empty catalogue', 400);

  const timings: Timings = { total_ms: 0, catalogue_ms: cat.ms };
  if (stt) timings.stt_ms = stt.ms;
  const transcript = (req.text ?? stt?.value.transcript ?? '').trim();

  // ---- lang core: segment -> top-5 candidates per item segment
  const tMatch = performance.now();
  const rawSegments = segmentUtterance(transcript);
  const segments: SegmentInfo[] = rawSegments.map((s, index): SegmentInfo => {
    if (s.type === 'command') return { type: 'command', index, raw: s.raw, command: s.command };
    const candidates = matchSegment(s.chunk, shop.catalogue, shop.aliases, { limit: 5 }).flatMap((c) => {
      const item = shop.byId.get(c.shop_product_id);
      if (!item) return [];
      const { qty, unit } = resolveLineQuantity(s.chunk, item);
      return [{ ...c, qty, unit, price_paise: item.price_paise }];
    });
    return { type: 'item', index, raw: s.raw, quantity: s.chunk.quantity, size_hint: s.chunk.size_hint, candidates };
  });
  // Customers have no bills: bill commands are meaningless there, so drop them.
  const usable = req.mode === 'owner' ? segments : segments.filter((s) => s.type === 'item');
  timings.match_ms = ms(tMatch);

  const chunkLanguages = rawSegments.flatMap((s) => (s.type === 'item' && s.chunk.language ? [s.chunk.language] : []));
  const language: Language =
    languageOf(stt?.value.language) ?? req.language_hint ?? mostCommon(chunkLanguages) ?? 'en';

  // ---- LLM (skipped when there is nothing for it to decide)
  const needLlm = usable.some((s) => s.type === 'item');
  let llm: LlmResult | null = null;
  if (needLlm) {
    const tLlm = performance.now();
    try {
      llm = await callLlm(
        { apiKey: env.openrouterApiKey, models: env.llmModels, fetchImpl: env.fetchImpl },
        {
          system: systemPrompt(req.mode),
          user: userPrompt({ mode: req.mode, transcript, context: req.context, segments: usable, languageHint: req.language_hint }),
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
  const validated = validateCalls({ mode: req.mode, calls: llm?.calls ?? [], segments: usable, context: req.context });
  const intents = validated.intents.map((p) => p.intent);

  // ---- customer query_stock
  let stockAnswers: StockAnswer[] = [];
  if (req.mode === 'customer') {
    const ids = [...new Set(intents.flatMap((i) => (i.type === 'query_stock' ? i.shop_product_ids : [])))];
    if (ids.length) stockAnswers = await buildStockAnswers(client, req.shop_id, ids, shop);
  }

  const echo = buildEcho({ mode: req.mode, language, intents, byId: shop.byId, context: req.context, stockAnswers });
  timings.total_ms = ms(t0);
  const model = llm?.model ?? null;
  const response: VoiceResponse = {
    transcript,
    language: stt?.value.language ?? null,
    intents,
    echo_text: echo,
    ...(stockAnswers.length ? { resolved: { stock_answers: stockAnswers } } : {}),
    model,
    fast_path: !needLlm,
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
      fast_path: !needLlm,
    },
    debug: { notes: validated.notes, attempts: llm?.attempts ?? [], cold_catalogue: !warm },
  };
}

function mostCommon<T>(xs: readonly T[]): T | null {
  const counts = new Map<T, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best: T | null = null;
  let n = 0;
  for (const [k, v] of counts) if (v > n) [best, n] = [k, v];
  return best;
}
