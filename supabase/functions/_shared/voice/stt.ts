// Sarvam speech-to-text (spike a): saaras:v4, mode=translit (romanised output matches how aliases are
// written), language auto-detect, keyterms (<= 50 brand names) bias recognition.
export const SARVAM_URL = 'https://api.sarvam.ai/speech-to-text';
export const MAX_KEYTERMS = 50;

export class SttError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SttError';
  }
}

export interface SttOptions {
  audioBase64: string;
  apiKey: string;
  keyterms?: readonly string[];
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SttResult {
  transcript: string;
  /** e.g. "ta-IN"; null when Sarvam does not say. */
  language: string | null;
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function buildSttForm(audioBase64: string, keyterms: readonly string[] = []): FormData {
  const form = new FormData();
  const bytes = base64ToBytes(audioBase64);
  form.append('file', new Blob([bytes as BlobPart], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', 'saaras:v4');
  form.append('mode', 'translit');
  form.append('language_code', 'unknown');
  const terms = keyterms.filter(Boolean).slice(0, MAX_KEYTERMS);
  if (terms.length > 0) form.append('keyterms', JSON.stringify(terms));
  return form;
}

export async function transcribe(opts: SttOptions): Promise<SttResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(SARVAM_URL, {
      method: 'POST',
      headers: { 'api-subscription-key': opts.apiKey },
      body: buildSttForm(opts.audioBase64, opts.keyterms),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
  } catch (e) {
    throw new SttError(`Sarvam request failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const text = await res.text();
  let data: { transcript?: unknown; language_code?: unknown } | null = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* handled below */
  }
  if (!res.ok || !data) throw new SttError(`Sarvam HTTP ${res.status}: ${text.slice(0, 200)}`);
  return {
    transcript: typeof data.transcript === 'string' ? data.transcript.trim() : '',
    language: typeof data.language_code === 'string' ? data.language_code : null,
  };
}
