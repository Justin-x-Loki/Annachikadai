// Sarvam text-to-speech (bulbul). Used by the `tts` Edge Function; the app plays the MP3 it returns
// and falls back to the browser's speechSynthesis when this fails (src/voice/tts.web.ts).
// One attempt, 8 s: a reply that is late is worse than the browser voice.
export const SARVAM_TTS_URL = 'https://api.sarvam.ai/text-to-speech';
export const TTS_TIMEOUT_MS = 8_000;
/** Sarvam allows 2 500 characters; our echoes and the briefing script are far shorter. */
export const TTS_MAX_CHARS = 1_000;
export const DEFAULT_TTS_MODEL = 'bulbul:v3';

export type TtsLanguage = 'ta' | 'hi' | 'en';
const LANGUAGE_CODE: Record<TtsLanguage, string> = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };

export class TtsError extends Error {
  constructor(
    message: string,
    /** HTTP status Sarvam answered with; 0 when the request itself failed. */
    public readonly status = 0,
  ) {
    super(message);
    this.name = 'TtsError';
  }
}

export interface TtsConfig {
  /** Sarvam model, e.g. "bulbul:v3". */
  model?: string;
  /** Speaker name for that model (lowercase). Omitted: Sarvam's default speaker. */
  speaker?: string;
  /** 0.5..2.0; omitted: 1.0. */
  pace?: number;
}

export interface SynthesizeOptions extends TtsConfig {
  text: string;
  lang: TtsLanguage;
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Reads SARVAM_TTS_MODEL / SARVAM_TTS_SPEAKER / SARVAM_TTS_PACE; blanks and bad numbers are ignored. */
export function parseTtsConfig(model?: string, speaker?: string, pace?: string): TtsConfig {
  const cfg: TtsConfig = { model: model?.trim() || DEFAULT_TTS_MODEL };
  const s = speaker?.trim().toLowerCase();
  if (s) cfg.speaker = s;
  const p = Number(pace);
  if (pace?.trim() && Number.isFinite(p)) cfg.pace = Math.min(2, Math.max(0.5, p));
  return cfg;
}

export function buildTtsBody(
  text: string,
  lang: TtsLanguage,
  cfg: TtsConfig = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    text,
    language_code: LANGUAGE_CODE[lang],
    model: cfg.model ?? DEFAULT_TTS_MODEL,
    output_audio_codec: 'mp3',
    speech_sample_rate: 24000,
    // Says "₹412" and "2.5 kg" as words instead of spelling out symbols.
    enable_preprocessing: true,
  };
  if (cfg.speaker) body.speaker = cfg.speaker;
  if (cfg.pace !== undefined) body.pace = cfg.pace;
  return body;
}

/** Returns the base64 MP3 for `text`. Throws TtsError on any failure. */
export async function synthesize(opts: SynthesizeOptions): Promise<string> {
  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(SARVAM_TTS_URL, {
      method: 'POST',
      headers: { 'api-subscription-key': opts.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildTtsBody(opts.text, opts.lang, opts)),
      signal: AbortSignal.timeout(opts.timeoutMs ?? TTS_TIMEOUT_MS),
    });
  } catch (e) {
    throw new TtsError(`Sarvam TTS request failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const raw = await res.text();
  let data: { audios?: unknown } | null = null;
  try {
    data = JSON.parse(raw);
  } catch {
    /* handled below */
  }
  if (!res.ok || !data)
    throw new TtsError(`Sarvam TTS HTTP ${res.status}: ${raw.slice(0, 200)}`, res.status);
  const audios = Array.isArray(data.audios)
    ? data.audios.filter((a): a is string => typeof a === 'string' && a.length > 0)
    : [];
  if (audios.length === 0) throw new TtsError('Sarvam TTS returned no audio', res.status);
  // One clip per request for text this short; join defensively if Sarvam ever splits it.
  return audios.length === 1 ? audios[0] : joinBase64(audios);
}

function joinBase64(parts: string[]): string {
  let bin = '';
  for (const p of parts) bin += atob(p);
  return btoa(bin);
}
