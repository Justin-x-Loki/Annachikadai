// Platform-neutral TTS helpers shared by tts.web.ts and tts.native.ts (pure, no DOM, no native).
import type { Language } from '@shared/contracts/types.ts';

export const LOCALE: Record<Language, string> = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };
export const FALLBACK_ORDER = ['ta-IN', 'hi-IN', 'en-IN'];

/** Long text is spoken sentence by sentence above this many characters. */
export const SPLIT_ABOVE_CHARS = 140;

export function norm(tag: string): string {
  return tag.replace('_', '-').toLowerCase();
}

/**
 * Voice choice: the requested language first, then ta-IN -> hi-IN -> en-IN (exact tag), then the
 * same order by language prefix. `langOf` reads a voice's BCP 47 tag.
 */
export function pickVoiceBy<V>(voices: readonly V[], lang: Language, langOf: (v: V) => string): V | null {
  const order = [LOCALE[lang], ...FALLBACK_ORDER.filter((l) => l !== LOCALE[lang])];
  for (const tag of order) {
    const exact = voices.find((v) => norm(langOf(v)) === norm(tag));
    if (exact) return exact;
  }
  for (const tag of order) {
    const prefix = norm(tag).split('-')[0];
    const loose = voices.find((v) => norm(langOf(v)).startsWith(prefix));
    if (loose) return loose;
  }
  return null;
}

/**
 * Splits text into sentences. Chrome cuts a single long utterance off after about 15 seconds with
 * some voices, so anything longer than a short echo is queued in pieces.
 */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?।])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Splits `text` into pieces the engine accepts (sentences first, then hard cuts at `max`). */
export function speechParts(text: string, max: number): string[] {
  const sentences = text.length > SPLIT_ABOVE_CHARS ? splitSentences(text) : [text];
  const out: string[] = [];
  for (const s of sentences) {
    for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max));
  }
  return out;
}
