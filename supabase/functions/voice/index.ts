// `voice` Edge Function — WAVE 0 STUB. Task 2A replaces this file with the real pipeline (§2.1).
//
// What it does now:
//   POST { ...VoiceRequest }            → canned VoiceResponse (stub: true), valid against the contract
//   POST { spike: 'health' }            → which secrets are set (booleans only, never values) + model names
//   POST { spike: 'stt', audio_base64 } → Sarvam speech-to-text round trip + latency      (Wave 0 spike a)
//   POST { spike: 'llm', model, text }  → one OpenRouter tool-calling request + latency   (Wave 0 spike b)
// JWT verification is on at the gateway; spike modes are removed in Wave 2.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';

import { VoiceRequestSchema, type VoiceResponse } from '../_shared/contracts/voice.ts';
import { formatINR } from '../_shared/money.ts';

const ALLOWED_ORIGINS = new Set(['http://localhost:8081', 'http://127.0.0.1:8081']);

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') ?? '';
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.has(origin) ? origin : 'http://localhost:8081',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-region',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
  });
}

const env = (k: string) => Deno.env.get(k) ?? '';

// ---------------------------------------------------------------- spike a: Sarvam STT
async function spikeStt(body: Record<string, unknown>) {
  const audioB64 = String(body.audio_base64 ?? '');
  if (!audioB64) return { error: 'audio_base64 required' };
  const bytes = Uint8Array.from(atob(audioB64), (c) => c.charCodeAt(0));
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', 'saaras:v4');
  form.append('mode', String(body.stt_mode ?? 'translit'));
  form.append('language_code', String(body.language_code ?? 'unknown'));
  if (Array.isArray(body.keyterms)) form.append('keyterms', JSON.stringify(body.keyterms.slice(0, 50)));
  const t0 = performance.now();
  const res = await fetch('https://api.sarvam.ai/speech-to-text', {
    method: 'POST',
    headers: { 'api-subscription-key': env('SARVAM_API_KEY') },
    body: form,
    signal: AbortSignal.timeout(10_000),
  });
  const ms = Math.round(performance.now() - t0);
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch { /* keep raw */ }
  return { status: res.status, ms, result: parsed };
}

// ---------------------------------------------------------------- spike b: OpenRouter tools
const SPIKE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'switch_bill',
      description: 'The owner named a bill number ("Bill 2", "bill rendu"). Makes it the active bill.',
      parameters: {
        type: 'object',
        properties: { bill_no: { type: 'integer', minimum: 1, maximum: 5 } },
        required: ['bill_no'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_items',
      description: 'Add items to a bill. Use ONLY candidate ids from the catalogue list.',
      parameters: {
        type: 'object',
        properties: {
          bill_no: { type: ['integer', 'null'], description: 'Null = the active bill' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                shop_product_id: { type: 'string' },
                qty: { type: 'number' },
                unit: { type: 'string', enum: ['kg', 'g', 'l', 'ml', 'pcs'] },
                spoken: { type: 'string' },
                confidence: { type: 'number' },
              },
              required: ['shop_product_id', 'qty', 'unit', 'spoken', 'confidence'],
              additionalProperties: false,
            },
          },
        },
        required: ['bill_no', 'items'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'close_bill',
      description: 'Close a bill ("Bill 1 close", "total karo").',
      parameters: {
        type: 'object',
        properties: { bill_no: { type: ['integer', 'null'] } },
        required: ['bill_no'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_stock',
      description: 'Customer asks if items are available or their price.',
      parameters: {
        type: 'object',
        properties: { shop_product_ids: { type: 'array', items: { type: 'string' } } },
        required: ['shop_product_ids'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_clarification',
      description: 'No usable guess at all. Ask one short question with up to 5 options.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          options: {
            type: 'array',
            items: {
              type: 'object',
              properties: { shop_product_id: { type: 'string' }, label: { type: 'string' } },
              required: ['shop_product_id', 'label'],
              additionalProperties: false,
            },
          },
        },
        required: ['question', 'options'],
        additionalProperties: false,
      },
    },
  },
];

const SPIKE_SYSTEM = `You turn a kirana shop's spoken commands (Tamil, Hindi, English, mixed, romanised) into tool calls.
Grammar: "<target> <action> <details>". "Bill N" switches the active bill; items without a bill number go to the active bill.
Number words: onnu/ek/one=1, rendu/do/two=2, moonu/teen=3, naalu/chaar=4, anju/paanch=5; aadha/arai=0.5, paav/kaal=0.25, dedh=1.5.
Use ONLY shop_product_id values from the candidate list. Never invent ids. Confidence 0..1 per item.
Call every tool the utterance needs, in spoken order. Do not reply with text.`;

async function spikeLlm(body: Record<string, unknown>) {
  const model = String(body.model ?? env('LLM_MODEL'));
  const text = String(body.text ?? '').slice(0, 500);
  const candidates = Array.isArray(body.candidates) ? body.candidates.slice(0, 40) : [];
  const effort = body.reasoning_effort === undefined ? 'none' : String(body.reasoning_effort);
  const payload: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: SPIKE_SYSTEM },
      {
        role: 'user',
        content: `Mode: ${body.mode ?? 'owner'}. Active bill: ${body.active_bill ?? 'none'}.\nCandidates:\n${candidates
          .map((c) => JSON.stringify(c))
          .join('\n')}\nUtterance: ${text}`,
      },
    ],
    tools: SPIKE_TOOLS,
    tool_choice: 'auto',
    max_tokens: 800,
    provider: { sort: 'latency' },
  };
  if (effort !== 'omit') payload.reasoning = { effort };
  const t0 = performance.now();
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env('OPENROUTER_API_KEY')}`,
      'Content-Type': 'application/json',
      'X-Title': 'Annachikadai',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  const ms = Math.round(performance.now() - t0);
  const data = await res.json().catch(() => null);
  const msg = data?.choices?.[0]?.message;
  return {
    status: res.status,
    ms,
    model_used: data?.model ?? null,
    provider: data?.provider ?? null,
    finish_reason: data?.choices?.[0]?.finish_reason ?? null,
    tool_calls: (msg?.tool_calls ?? []).map((t: { function: { name: string; arguments: string } }) => ({
      name: t.function.name,
      arguments: t.function.arguments,
    })),
    content: msg?.content ?? null,
    usage: data?.usage ?? null,
    error: res.ok ? null : data,
  };
}

// ---------------------------------------------------------------- handler
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
  if (req.method !== 'POST') return json(req, { error: { code: 'bad_request', message: 'POST only' } }, 405);

  const started = performance.now();
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(req, { error: { code: 'bad_request', message: 'Body must be JSON' } }, 400);
  }

  if (body.spike === 'health') {
    return json(req, {
      ok: true,
      stub: true,
      secrets: {
        SARVAM_API_KEY: env('SARVAM_API_KEY').length > 0,
        OPENROUTER_API_KEY: env('OPENROUTER_API_KEY').length > 0,
      },
      llm: { model: env('LLM_MODEL') || null, fallback: env('LLM_FALLBACK_MODELS') || null },
      region: env('SB_REGION') || null,
      shared_import_ok: formatINR(41250) === '₹412.50',
    });
  }
  if (body.spike === 'stt') return json(req, await spikeStt(body));
  if (body.spike === 'llm') return json(req, await spikeLlm(body));

  const parsed = VoiceRequestSchema.safeParse(body);
  if (!parsed.success) {
    return json(req, { error: { code: 'bad_request', message: parsed.error.message } }, 400);
  }
  const r = parsed.data;
  const transcript = r.text ?? 'Bill 1, rendu kilo sakkarai';
  const response: VoiceResponse = {
    transcript,
    language: r.text ? null : 'ta-IN',
    intents:
      r.mode === 'owner'
        ? [{ type: 'switch_bill', bill_no: r.context.active_bill ?? 1 }]
        : [{ type: 'place_order' }],
    echo_text: r.mode === 'owner' ? `Bill ${r.context.active_bill ?? 1}` : 'Stub reply',
    model: null,
    fast_path: true,
    stub: true,
    timings: { total_ms: Math.round(performance.now() - started) },
  };
  return json(req, response);
});
