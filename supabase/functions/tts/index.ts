// `tts` Edge Function: text -> Sarvam bulbul speech, returned as MP3 bytes.
// Body: { text: string (1..1000 chars), lang: 'ta' | 'hi' | 'en' }.
// Reply: 200 application/octet-stream (MP3), or JSON { error: { code, message } }.
// Signed-in callers only (owners and anonymous-signed-in customers); JWT is verified at the gateway
// and again here. Voice settings come from secrets: SARVAM_TTS_MODEL, SARVAM_TTS_SPEAKER, SARVAM_TTS_PACE.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';

import { createClient } from '@supabase/supabase-js';

import { corsHeaders, parseExtraOrigins } from '../_shared/voice/cors.ts';
import { base64ToBytes } from '../_shared/voice/stt.ts';
import {
  parseTtsConfig,
  synthesize,
  TTS_MAX_CHARS,
  TtsError,
  type TtsLanguage,
} from '../_shared/voice/tts.ts';

const env = (k: string): string => Deno.env.get(k) ?? '';
const extraOrigins = parseExtraOrigins(env('ALLOWED_ORIGINS'));
const ttsConfig = parseTtsConfig(
  env('SARVAM_TTS_MODEL'),
  env('SARVAM_TTS_SPEAKER'),
  env('SARVAM_TTS_PACE'),
);
const LANGS: readonly TtsLanguage[] = ['ta', 'hi', 'en'];

function fail(req: Request, code: string, message: string, status: number): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: {
      ...corsHeaders(req.headers.get('origin'), extraOrigins),
      'Content-Type': 'application/json',
    },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS')
    return new Response('ok', { headers: corsHeaders(req.headers.get('origin'), extraOrigins) });
  if (req.method !== 'POST') return fail(req, 'bad_request', 'POST only', 405);

  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '');
  if (!jwt) return fail(req, 'unauthorized', 'Missing Authorization header', 401);

  let body: { text?: unknown; lang?: unknown };
  try {
    body = await req.json();
  } catch {
    return fail(req, 'bad_request', 'Body must be JSON', 400);
  }
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const lang = body.lang as TtsLanguage;
  if (!text || text.length > TTS_MAX_CHARS)
    return fail(req, 'bad_request', `text must be 1..${TTS_MAX_CHARS} characters`, 400);
  if (!LANGS.includes(lang)) return fail(req, 'bad_request', 'lang must be ta, hi or en', 400);

  const client = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: claims, error: claimsError } = await client.auth.getClaims(jwt);
  if (claimsError || !claims?.claims?.sub)
    return fail(req, 'unauthorized', 'Invalid or expired session', 401);

  const apiKey = env('SARVAM_API_KEY');
  if (!apiKey) return fail(req, 'internal', 'SARVAM_API_KEY is not set', 500);

  try {
    const audio = await synthesize({ text, lang, apiKey, ...ttsConfig });
    return new Response(base64ToBytes(audio) as BodyInit, {
      headers: {
        ...corsHeaders(req.headers.get('origin'), extraOrigins),
        // octet-stream so supabase-js `functions.invoke` hands the client a Blob.
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('tts failed:', message);
    const status = e instanceof TtsError && e.status === 429 ? 429 : 502;
    return fail(
      req,
      status === 429 ? 'rate_limited' : 'upstream',
      'Text-to-speech is unavailable',
      status,
    );
  }
});
