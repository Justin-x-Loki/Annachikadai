// `voice` Edge Function (implementation_plan.md §2.1). Thin handler: CORS, auth, parse, then the
// pipeline in _shared/voice/pipeline.ts. Env access (Deno.env / EdgeRuntime) lives only here.
// JWT verification is on at the gateway; the caller-scoped client below makes every read and the
// voice_events insert go through RLS. The function never writes billing data.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';

import { createClient } from '@supabase/supabase-js';

import { VoiceRequestSchema, type VoiceError } from '../_shared/contracts/voice.ts';
import { corsHeaders, parseExtraOrigins } from '../_shared/voice/cors.ts';
import { parseModels, runPipeline, STATUS_FOR, VoiceHttpError, type VoiceEventRow } from '../_shared/voice/pipeline.ts';
import { parseVisionModels } from '../_shared/voice/vision.ts';

const env = (k: string): string => Deno.env.get(k) ?? '';
const extraOrigins = parseExtraOrigins(env('ALLOWED_ORIGINS'));

function respond(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req.headers.get('origin'), extraOrigins), 'Content-Type': 'application/json' },
  });
}

function fail(req: Request, code: VoiceError['error']['code'], message: string, status = STATUS_FOR[code]): Response {
  const body: VoiceError = { error: { code, message } };
  return respond(req, body, status);
}

function background(task: Promise<unknown>): void {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (runtime) runtime.waitUntil(task);
  else void task;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req.headers.get('origin'), extraOrigins) });
  if (req.method !== 'POST') return fail(req, 'bad_request', 'POST only', 405);

  const startedAt = performance.now();
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail(req, 'bad_request', 'Body must be JSON');
  }

  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '');
  if (!jwt) return fail(req, 'unauthorized', 'Missing Authorization header');

  const parsed = VoiceRequestSchema.safeParse(body);
  if (!parsed.success) return fail(req, 'bad_request', parsed.error.message);

  try {
    // RLS applies to every query below: the client carries the caller's JWT.
    const client = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: claims, error: claimsError } = await client.auth.getClaims(jwt);
    const userId = claims?.claims?.sub;
    if (claimsError || !userId) return fail(req, 'unauthorized', 'Invalid or expired session');

    const result = await runPipeline({
      client,
      userId,
      startedAt,
      request: parsed.data,
      env: {
        sarvamApiKey: env('SARVAM_API_KEY'),
        openrouterApiKey: env('OPENROUTER_API_KEY'),
        llmModels: parseModels(env('LLM_MODEL'), env('LLM_FALLBACK_MODELS')),
        // Round 4: photo reading ("idha add panniko" + image). Default anthropic/claude-haiku-5.5.
        visionModels: parseVisionModels(env('LLM_VISION_MODEL'), env('LLM_FALLBACK_MODELS')),
        // Finale: unknown barcodes looked up in Open Food Facts only when BARCODE_LOOKUP=openfoodfacts.
        barcodeLookup: env('BARCODE_LOOKUP'),
      },
    });

    const event: VoiceEventRow = result.event;
    background(
      Promise.resolve(client.from('voice_events').insert(event)).then(({ error }) => {
        if (error) console.error('voice_events insert failed:', error.message);
      }),
    );
    if (result.debug.notes.length || result.debug.prenormalise.length || result.debug.attempts.some((a) => !a.ok) || result.debug.vision || result.debug.barcode) {
      console.log('voice debug', JSON.stringify(result.debug));
    }
    return respond(req, result.response);
  } catch (e) {
    if (e instanceof VoiceHttpError) {
      console.error(`voice ${e.code}:`, e.message);
      return fail(req, e.code, e.message, e.status);
    }
    console.error('voice internal error:', e);
    return fail(req, 'internal', e instanceof Error ? e.message : 'Unexpected error');
  }
});
