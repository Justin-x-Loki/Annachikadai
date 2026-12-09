import { describe, expect, it, vi } from 'vitest';

import addItems from '../__fixtures__/openrouter-haiku-add-items.json';
import errorPayload from '../__fixtures__/openrouter-error.json';
import geminiStock from '../__fixtures__/openrouter-gemini-query-stock.json';
import malformed from '../__fixtures__/openrouter-malformed.json';
import { buildRequestBody, callLlm, LLM_TIMEOUT_MS, LlmError, MAX_MODELS, parseLlmResponse } from '../llm.ts';
import { toolsFor } from '../tools.ts';

const tools = toolsFor('customer');
const input = { system: 'SYS', user: 'USER', tools };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const bodyOf = (mock: ReturnType<typeof vi.fn>, n: number) =>
  JSON.parse((mock.mock.calls[n] as unknown as [string, { body: string }])[1].body);

describe('parseLlmResponse', () => {
  it('parses tool calls from a recorded Haiku response', () => {
    const { calls, model } = parseLlmResponse(addItems);
    expect(model).toBe('anthropic/claude-haiku-5.5');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.name).toBe('add_items');
    expect(calls[0]?.parsed).toBe(true);
    expect((calls[0]?.args as { items: unknown[] }).items).toHaveLength(2);
  });

  it('flags truncated JSON arguments as unparsed', () => {
    const { calls } = parseLlmResponse(malformed);
    expect(calls[0]).toMatchObject({ name: 'add_items', parsed: false });
  });

  it('throws on an error payload', () => {
    expect(() => parseLlmResponse(errorPayload)).toThrow(LlmError);
  });
});

describe('callLlm', () => {
  const cfg = { apiKey: 'k', models: ['anthropic/claude-haiku-5.5', 'google/gemini-3.8-flash'] };

  it('sends per-model params, latency routing and cache_control on the Anthropic system block', async () => {
    const fetchImpl = vi.fn(async () => reply(addItems));
    const res = await callLlm({ ...cfg, fetchImpl: fetchImpl as unknown as typeof fetch }, input);
    expect(res.model).toBe('anthropic/claude-haiku-5.5');
    expect(res.malformed).toBe(false);
    const body = bodyOf(fetchImpl, 0);
    expect(body.model).toBe('anthropic/claude-haiku-5.5');
    expect(body.reasoning).toEqual({ effort: 'low' });
    expect(body.provider).toEqual({ sort: 'latency' });
    expect(body.tool_choice).toBe('auto');
    expect(body.models).toBeUndefined();
    expect(body.messages[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(body.messages[1]).toEqual({ role: 'user', content: 'USER' });
  });

  it('does not add cache_control for non-Anthropic models', () => {
    const body = buildRequestBody('google/gemini-3.8-flash', 'SYS', 'USER', tools) as { messages: { content: unknown }[] };
    expect(body.messages[0]?.content).toBe('SYS');
  });

  it('falls back to the next model (own params) when the first fails', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(reply(errorPayload, 502)).mockResolvedValueOnce(reply(geminiStock));
    const res = await callLlm({ ...cfg, fetchImpl: fetchImpl as unknown as typeof fetch }, input);
    expect(res.model).toBe('google/gemini-3.8-flash');
    expect(res.calls[0]?.name).toBe('query_stock');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const second = bodyOf(fetchImpl, 1);
    expect(second.model).toBe('google/gemini-3.8-flash');
    expect(second.reasoning).toEqual({ effort: 'low' });
    expect(res.attempts.map((a) => a.ok)).toEqual([false, true]);
  });

  it('gives the primary one attempt: a malformed tool call goes straight to the fallback', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(reply(malformed)).mockResolvedValueOnce(reply(geminiStock));
    const res = await callLlm({ ...cfg, fetchImpl: fetchImpl as unknown as typeof fetch }, input);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchImpl, 1).model).toBe('google/gemini-3.8-flash');
    expect(res.model).toBe('google/gemini-3.8-flash');
    expect(res.malformed).toBe(false);
    expect(res.attempts).toEqual([
      { model: 'anthropic/claude-haiku-5.5', ok: false, reason: 'malformed tool call' },
      { model: 'google/gemini-3.8-flash', ok: true },
    ]);
  });

  it('tries at most two models (primary + one fallback), each with a 4 s timeout', async () => {
    const fetchImpl = vi.fn(async () => reply(errorPayload, 502));
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await expect(
      callLlm({ apiKey: 'k', models: ['a/one', 'b/two', 'c/three'], fetchImpl: fetchImpl as unknown as typeof fetch }, input),
    ).rejects.toThrow(LlmError);
    expect(fetchImpl).toHaveBeenCalledTimes(MAX_MODELS);
    expect(timeout.mock.calls.map((c) => c[0])).toEqual([LLM_TIMEOUT_MS, LLM_TIMEOUT_MS]);
    expect(LLM_TIMEOUT_MS).toBe(4_000);
    timeout.mockRestore();
  });

  it('returns the malformed answer (for validate to downgrade) when nothing better exists', async () => {
    const fetchImpl = vi.fn(async () => reply(malformed));
    const res = await callLlm(
      { apiKey: 'k', models: ['anthropic/claude-haiku-5.5'], fetchImpl: fetchImpl as unknown as typeof fetch },
      input,
    );
    expect(res.malformed).toBe(true);
  });

  it('throws LlmError when every model fails', async () => {
    const fetchImpl = vi.fn(async () => reply(errorPayload, 502));
    await expect(callLlm({ ...cfg, fetchImpl: fetchImpl as unknown as typeof fetch }, input)).rejects.toThrow(LlmError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
