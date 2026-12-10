import { describe, expect, it } from 'vitest';

import { buildTtsBody, parseTtsConfig, SARVAM_TTS_URL, synthesize, TtsError } from '../tts.ts';

const okFetch =
  (
    audios: unknown,
    status = 200,
    calls: { url: string; init?: RequestInit }[] = [],
  ): typeof fetch =>
  async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ request_id: 'r1', audios }), { status });
  };

describe('parseTtsConfig', () => {
  it('defaults to bulbul:v3 with Sarvam’s default speaker and pace', () => {
    expect(parseTtsConfig('', '', '')).toEqual({ model: 'bulbul:v3' });
    expect(parseTtsConfig(undefined, undefined, undefined)).toEqual({ model: 'bulbul:v3' });
  });
  it('lowercases the speaker, clamps pace and ignores bad numbers', () => {
    expect(parseTtsConfig('bulbul:v3', ' Kavya ', '3')).toEqual({
      model: 'bulbul:v3',
      speaker: 'kavya',
      pace: 2,
    });
    expect(parseTtsConfig('', '', '0.9')).toEqual({ model: 'bulbul:v3', pace: 0.9 });
    expect(parseTtsConfig('', '', 'fast')).toEqual({ model: 'bulbul:v3' });
  });
});

describe('buildTtsBody', () => {
  it('maps the language and asks for MP3', () => {
    expect(buildTtsBody('Bill 1, ₹412', 'ta')).toEqual({
      text: 'Bill 1, ₹412',
      language_code: 'ta-IN',
      model: 'bulbul:v3',
      output_audio_codec: 'mp3',
      speech_sample_rate: 24000,
      enable_preprocessing: true,
    });
    expect(buildTtsBody('x', 'hi').language_code).toBe('hi-IN');
    expect(buildTtsBody('x', 'en').language_code).toBe('en-IN');
  });
  it('sends speaker and pace only when set', () => {
    const body = buildTtsBody('x', 'en', { model: 'bulbul:v3', speaker: 'anand', pace: 1.1 });
    expect(body.speaker).toBe('anand');
    expect(body.pace).toBe(1.1);
    expect('speaker' in buildTtsBody('x', 'en')).toBe(false);
  });
});

describe('synthesize', () => {
  it('posts to Sarvam with the key header and returns the audio', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const audio = await synthesize({
      text: 'hello',
      lang: 'en',
      apiKey: 'k',
      fetchImpl: okFetch(['QUJD'], 200, calls),
    });
    expect(audio).toBe('QUJD');
    expect(calls[0].url).toBe(SARVAM_TTS_URL);
    expect((calls[0].init?.headers as Record<string, string>)['api-subscription-key']).toBe('k');
    expect(JSON.parse(calls[0].init?.body as string).language_code).toBe('en-IN');
  });
  it('joins several clips', async () => {
    const audio = await synthesize({
      text: 'x',
      lang: 'en',
      apiKey: 'k',
      fetchImpl: okFetch([btoa('AB'), btoa('CD')]),
    });
    expect(atob(audio)).toBe('ABCD');
  });
  it('throws TtsError with the status on HTTP errors, empty audio and network failures', async () => {
    await expect(
      synthesize({ text: 'x', lang: 'en', apiKey: 'k', fetchImpl: okFetch([], 429) }),
    ).rejects.toMatchObject({
      name: 'TtsError',
      status: 429,
    });
    await expect(
      synthesize({ text: 'x', lang: 'en', apiKey: 'k', fetchImpl: okFetch([]) }),
    ).rejects.toBeInstanceOf(TtsError);
    const down: typeof fetch = async () => {
      throw new Error('offline');
    };
    await expect(
      synthesize({ text: 'x', lang: 'en', apiKey: 'k', fetchImpl: down }),
    ).rejects.toMatchObject({ status: 0 });
  });
});
