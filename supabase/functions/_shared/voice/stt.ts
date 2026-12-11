// Sarvam speech-to-text (spike a): saaras:v4, mode=translit (romanised output matches how aliases are
// written), language auto-detect, keyterms (<= 50: commands, hero products, brands) bias recognition.
// One attempt, 6 s: a slow call must fail fast so the counter can say "say it again".
import { parseNumberToken } from '../lang/numbers.ts';

export const SARVAM_URL = 'https://api.sarvam.ai/speech-to-text';
export const MAX_KEYTERMS = 50;
export const MAX_KEYTERM_CHARS = 64;
export const STT_TIMEOUT_MS = 6_000;

/** Commands the counter depends on. Sent first, on every request, cold isolate or warm. */
export const COMMAND_KEYTERMS = ['Bill', 'close', 'cancel', 'ready', 'pickup', 'order'] as const;
export const HERO_KEYTERMS = ['Parle-G', 'Surf Excel', 'Fortune', 'Maggi'] as const;

/**
 * Keyterm order: fixed command list, then hero products, then the shop's brands (catalogue order;
 * there is no sales count to sort by yet). Needs no catalogue for the first two groups, so a cold
 * isolate still biases recognition towards "Bill", "ready", "pickup".
 */
export function buildKeyterms(brands: readonly string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const term of [...COMMAND_KEYTERMS, ...HERO_KEYTERMS, ...brands]) {
    const t = term.trim();
    const key = t.toLowerCase();
    if (!t || t.length > MAX_KEYTERM_CHARS || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length === MAX_KEYTERMS) break;
  }
  return out;
}

/** Words that show a person was talking (a number, an arrival, a request), never part of an echo. */
const ECHO_BREAKERS = new Set([
  'aaya', 'aayi', 'vandhachu', 'vandhuchu', 'vandhu', 'iruku', 'irukku', 'irukka', 'add', 'pannu', 'pannikko', 'panniko', 'venum', 'kudunga',
  'kodunga', 'do', 'de', 'dena', 'chahiye', 'karo', 'kar', 'stock', 'new', 'more', 'give', 'want', 'need', 'came', 'received', 'how', 'many',
  'evlo', 'kitna', 'rate', 'rupees', 'rs', 'packet', 'packets', 'kilo', 'kg', 'litre', 'and', 'aur', 'this', 'idha', 'indha',
]);
const MIN_ECHO_PIECES = 6;
const ECHO_SHARE = 0.8;

/**
 * Speech-to-text sometimes answers near-silent audio with our own keyterm hint list ("Parle-G, Gold
 * Winner, Idhayam, Aashirvaad, …", seen in the scan webcam test). True when the transcript is at least
 * 6 comma-separated pieces, >= 80% of them are exactly one of the hint terms / shop brands, and no piece
 * holds a number or a word a speaker would add (an arrival, a verb, a unit). The caller treats it as
 * nothing heard.
 */
export function isKeytermEcho(transcript: string, terms: readonly string[]): boolean {
  const pieces = transcript
    .split(/[,;\n|]+/)
    .map((p) => p.replace(/[.!?]+\s*$/, '').trim())
    .filter(Boolean);
  if (pieces.length < MIN_ECHO_PIECES) return false;
  const key = (t: string): string => t.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
  const known = new Set(terms.map(key).filter(Boolean));
  let hits = 0;
  for (const p of pieces) {
    const words = p.toLowerCase().split(/[\s-]+/).map((w) => w.replace(/[^a-z0-9]/g, '')).filter(Boolean);
    if (words.some((w) => /\d/.test(w) || parseNumberToken(w) !== null || ECHO_BREAKERS.has(w))) return false;
    if (known.has(key(p))) hits++;
  }
  return hits / pieces.length >= ECHO_SHARE;
}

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
      signal: AbortSignal.timeout(opts.timeoutMs ?? STT_TIMEOUT_MS),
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
