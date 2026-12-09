import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { invokeVoice, VOICE_TIMEOUT_MESSAGE, VOICE_TIMEOUT_MS, VoiceCallError } from '../voice.ts';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../supabase', () => ({ supabase: { functions: { invoke } }, SUPABASE_REGION: undefined }));

const body = { mode: 'owner' as const, shop_id: 's', text: 'bill 1', context: { open_bills: [] } };
const ok = {
  transcript: 'bill 1',
  intents: [],
  echo_text: 'Bill 1',
  model: null,
  fast_path: true,
  timings: { total_ms: 5 },
};

describe('invokeVoice timeout (audit 3.8)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('aborts after 10 s with the "say it again" message', async () => {
    let signal: AbortSignal | undefined;
    invoke.mockImplementation((_name: string, opts: { signal: AbortSignal }) => {
      signal = opts.signal;
      return new Promise(() => {}); // never answers
    });
    const call = invokeVoice(body);
    const caught = call.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const err = await caught;
    expect(err).toBeInstanceOf(VoiceCallError);
    expect((err as VoiceCallError).code).toBe('timeout');
    expect((err as VoiceCallError).message).toBe(VOICE_TIMEOUT_MESSAGE);
    expect(VOICE_TIMEOUT_MESSAGE).toBe("Didn't get that, say it again");
    expect(signal?.aborted).toBe(true);
  });

  it('returns a fast reply and leaves no timer behind', async () => {
    invoke.mockResolvedValue({ data: ok, error: null });
    await expect(invokeVoice(body)).resolves.toMatchObject({ echo_text: 'Bill 1' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still reports a network failure as before', async () => {
    invoke.mockResolvedValue({ data: null, error: new Error('Failed to fetch') });
    await expect(invokeVoice(body)).rejects.toMatchObject({ code: 'network', message: 'Failed to fetch' });
  });
});
