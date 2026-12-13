// Browser TTS via speechSynthesis: the fallback when Sarvam TTS (tts.web.ts) fails. Voice choice: the requested language first, then
// ta-IN -> hi-IN -> en-IN, then any en-* voice, then the browser default.
import type { Language } from '@shared/contracts/types.ts';

import { NotImplemented } from './recorderShared.ts';
import type { Tts, TtsSpeakOptions } from './types.ts';
import { ttsStarted } from './voiceActivity.ts';

export { NotImplemented };

const LOCALE: Record<Language, string> = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };
const FALLBACK_ORDER = ['ta-IN', 'hi-IN', 'en-IN'];

function norm(tag: string): string {
  return tag.replace('_', '-').toLowerCase();
}

/** Pure voice picker (exported for tests). */
export function pickVoice(
  voices: readonly SpeechSynthesisVoice[],
  lang: Language,
): SpeechSynthesisVoice | null {
  const order = [LOCALE[lang], ...FALLBACK_ORDER.filter((l) => l !== LOCALE[lang])];
  for (const tag of order) {
    const exact = voices.find((v) => norm(v.lang) === norm(tag));
    if (exact) return exact;
  }
  for (const tag of order) {
    const prefix = norm(tag).split('-')[0];
    const loose = voices.find((v) => norm(v.lang).startsWith(prefix));
    if (loose) return loose;
  }
  return null;
}

/**
 * Splits text into sentences (exported for tests). Chrome cuts a single long utterance off after
 * about 15 seconds with some voices, so anything longer than a short echo is queued in pieces.
 */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?।])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function createBrowserTts(): Tts {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  let voices: SpeechSynthesisVoice[] = synth ? synth.getVoices() : [];
  let pending: { text: string; lang: Language; opts?: TtsSpeakOptions } | null = null;

  const speakNow = (text: string, lang: Language, opts?: TtsSpeakOptions) => {
    if (!synth) {
      opts?.onEnd?.();
      return;
    }
    synth.cancel();
    const voice = pickVoice(voices, lang);
    const parts = text.length > 140 ? splitSentences(text) : [text];
    let ended = false;
    let endActivity: (() => void) | null = null; // hands-free listening pauses while this speaks
    const end = () => {
      if (ended) return;
      ended = true;
      endActivity?.();
      opts?.onEnd?.();
    };
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      if (voice) {
        u.voice = voice;
        u.lang = voice.lang;
      } else {
        u.lang = LOCALE[lang];
      }
      // The last sentence ending, or any sentence failing or being cancelled, ends the whole text.
      if (i === 0)
        u.onstart = () => {
          if (!ended && !endActivity) endActivity = ttsStarted();
        };
      if (i === parts.length - 1) u.onend = end;
      u.onerror = end;
      synth.speak(u);
    });
  };

  // Chrome loads voices asynchronously: refresh on voiceschanged and flush a waiting request.
  synth?.addEventListener?.('voiceschanged', () => {
    voices = synth.getVoices();
    if (pending) {
      const p = pending;
      pending = null;
      speakNow(p.text, p.lang, p.opts);
    }
  });

  return {
    speak(text, lang, opts) {
      if (!synth || !text.trim()) {
        opts?.onEnd?.();
        return;
      }
      if (voices.length === 0) voices = synth.getVoices();
      if (voices.length === 0) {
        // Not loaded yet: remember the latest request; speak when voiceschanged fires.
        // Also fall back after 700 ms (some browsers never fire the event or have no voices).
        synth.cancel();
        pending?.opts?.onEnd?.(); // the request this one replaces will never be spoken
        const mine = { text, lang, opts };
        pending = mine;
        setTimeout(() => {
          if (pending === mine) {
            pending = null;
            speakNow(text, lang, opts);
          }
        }, 700);
        return;
      }
      pending = null;
      speakNow(text, lang, opts);
    },
    cancel() {
      pending?.opts?.onEnd?.();
      pending = null;
      synth?.cancel();
    },
    hasVoice(lang) {
      if (!synth) return false;
      if (voices.length === 0) voices = synth.getVoices();
      if (voices.length === 0) return null; // Chrome has not loaded its voice list yet
      return voices.some((v) => norm(v.lang).startsWith(lang));
    },
  };
}
