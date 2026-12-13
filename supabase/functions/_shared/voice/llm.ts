// OpenRouter chat completions with function tools (plain fetch, no SDK).
// Time budget (round 3 audit §3.8): the primary model gets ONE attempt of 4 s, then ONE fallback model
// gets one attempt of 4 s. Worst case 8 s, down from ~32 s. Further fallbacks in the list are ignored.
// Fallback is done HERE, in code: each model gets its own params (Gemini rejects reasoning "none",
// Haiku is slower/worse with it), instead of OpenRouter's `models` array which sends one setting to all.
import type { ToolDef } from './tools.ts';
import type { ProposedCall } from './types.ts';

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const LLM_TIMEOUT_MS = 4_000;
/** Primary + one fallback. */
export const MAX_MODELS = 2;

export class LlmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmError';
  }
}

export interface LlmConfig {
  apiKey: string;
  /** Primary first, then fallbacks, tried in order. */
  models: readonly string[];
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface LlmResult {
  calls: ProposedCall[];
  /** Model that actually answered (as reported by OpenRouter, else the one requested). */
  model: string;
  /** True when some tool call had unparseable arguments / an unknown name on every model tried. */
  malformed: boolean;
  /** Per-attempt log, for diagnostics. */
  attempts: { model: string; ok: boolean; reason?: string }[];
}

/** Request params that depend on the model. "low" works for both Haiku and Gemini (spike b). */
export function modelParams(_model: string): Record<string, unknown> {
  return { reasoning: { effort: 'low' } };
}

/** A user message: plain text, or content parts (text + image_url) for vision models. */
export type UserContent = string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[];

/** The stable system block carries cache_control for Anthropic models (OpenRouter passes it through). */
export function buildMessages(model: string, system: string, user: UserContent): unknown[] {
  const systemMessage = model.startsWith('anthropic/')
    ? { role: 'system', content: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] }
    : { role: 'system', content: system };
  return [systemMessage, { role: 'user', content: user }];
}

export function buildRequestBody(
  model: string,
  system: string,
  user: UserContent,
  tools: readonly ToolDef[] | readonly GenericTool[],
  toolChoice: unknown = 'auto',
): Record<string, unknown> {
  return {
    model,
    messages: buildMessages(model, system, user),
    tools,
    tool_choice: toolChoice,
    max_tokens: 800,
    provider: { sort: 'latency' },
    ...modelParams(model),
  };
}

interface RawToolCall {
  function?: { name?: unknown; arguments?: unknown };
}

/** Pulls tool calls out of an OpenRouter response. Throws LlmError for error payloads. */
export function parseLlmResponse(data: unknown): { calls: ProposedCall[]; model: string | null } {
  const d = data as { error?: { message?: unknown } | null; model?: unknown; choices?: { message?: { tool_calls?: RawToolCall[] } }[] } | null;
  if (!d || typeof d !== 'object') throw new LlmError('Empty response');
  if (d.error) throw new LlmError(`OpenRouter error: ${String(d.error.message ?? JSON.stringify(d.error)).slice(0, 200)}`);
  const choice = d.choices?.[0];
  if (!choice) throw new LlmError('No choices in response');
  const calls: ProposedCall[] = (choice.message?.tool_calls ?? []).map((t) => {
    const name = typeof t.function?.name === 'string' ? t.function.name : '';
    const rawArgs = t.function?.arguments;
    if (rawArgs === undefined || rawArgs === null || rawArgs === '') return { name, args: {}, parsed: true };
    if (typeof rawArgs === 'object') return { name, args: rawArgs, parsed: true };
    try {
      return { name, args: JSON.parse(String(rawArgs)), parsed: true };
    } catch {
      return { name, args: undefined, parsed: false };
    }
  });
  return { calls, model: typeof d.model === 'string' ? d.model : null };
}

function isMalformed(calls: readonly ProposedCall[], allowed: ReadonlySet<string>): boolean {
  return calls.some((c) => !c.parsed || !allowed.has(c.name));
}

/** A function tool that is not an intent (the vision reader's report_product). */
export interface GenericTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export async function callLlm(
  cfg: LlmConfig,
  input: { system: string; user: UserContent; tools: readonly ToolDef[] | readonly GenericTool[]; toolChoice?: unknown },
): Promise<LlmResult> {
  const doFetch = cfg.fetchImpl ?? fetch;
  const allowed = new Set(input.tools.map((t) => t.function.name as string));
  const attempts: LlmResult['attempts'] = [];
  let lastMalformed: LlmResult | null = null;

  for (const model of cfg.models.slice(0, MAX_MODELS)) {
    // One attempt per model: a malformed tool call, a timeout or an HTTP failure all move on to the fallback.
    let parsed: { calls: ProposedCall[]; model: string | null };
    try {
      const res = await doFetch(OPENROUTER_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json',
          'X-Title': 'Annachikadai',
        },
        body: JSON.stringify(buildRequestBody(model, input.system, input.user, input.tools, input.toolChoice)),
        signal: AbortSignal.timeout(cfg.timeoutMs ?? LLM_TIMEOUT_MS),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new LlmError(`HTTP ${res.status}: ${JSON.stringify(data?.error ?? data).slice(0, 200)}`);
      parsed = parseLlmResponse(data);
    } catch (e) {
      attempts.push({ model, ok: false, reason: e instanceof Error ? e.message : String(e) });
      continue;
    }
    const malformed = isMalformed(parsed.calls, allowed);
    const result: LlmResult = { calls: parsed.calls, model: parsed.model ?? model, malformed, attempts };
    if (!malformed) {
      attempts.push({ model, ok: true });
      return result;
    }
    attempts.push({ model, ok: false, reason: 'malformed tool call' });
    lastMalformed = result;
  }
  // Every model failed or stayed malformed. Hand back the malformed answer (validate.ts downgrades it
  // to a clarification) rather than failing the whole request; only a total transport failure throws.
  if (lastMalformed) return lastMalformed;
  throw new LlmError(`All models failed: ${attempts.map((a) => `${a.model}: ${a.reason}`).join(' | ')}`);
}
