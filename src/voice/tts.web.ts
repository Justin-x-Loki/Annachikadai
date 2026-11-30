// Browser TTS via speechSynthesis. Voice choice: the requested language first, then
// ta-IN -> hi-IN -> en-IN, then any en-* voice, then the browser default.
import type { Language } from '@shared/contracts/types.ts';

import { NotImplemented } from './recorderShared.ts';
import type { Tts } from './types.ts';

export { NotImplemented };

const LOCALE: Record<Language, string> = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };
const FALLBACK_ORDER = ['ta-IN', 'hi-IN', 'en-IN'];

function norm(tag: string): string {
  return tag.replace('_', '-').toLowerCase();
}

/** Pure voice picker (exported for tests). */
export function pickVoice(voices: readonly SpeechSynthesisVoice[], lang: Language): SpeechSynthesisVoice | null {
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

export function createTts(): Tts {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  let voices: SpeechSynthesisVoice[] = synth ? synth.getVoices() : [];
  let pending: { text: string; lang: Language } | null = null;

  const speakNow = (text: string, lang: Language) => {
    if (!synth) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voice = pickVoice(voices, lang);
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    } else {
      u.lang = LOCALE[lang];
    }
    synth.speak(u);
  };

  // Chrome loads voices asynchronously: refresh on voiceschanged and flush a waiting request.
  synth?.addEventListener?.('voiceschanged', () => {
    voices = synth.getVoices();
    if (pending) {
      const p = pending;
      pending = null;
      speakNow(p.text, p.lang);
    }
  });

  return {
    speak(text, lang) {
      if (!synth || !text.trim()) return;
      if (voices.length === 0) voices = synth.getVoices();
      if (voices.length === 0) {
        // Not loaded yet: remember the latest request; speak when voiceschanged fires.
        // Also fall back after 700 ms (some browsers never fire the event or have no voices).
        synth.cancel();
        const mine = { text, lang };
        pending = mine;
        setTimeout(() => {
          if (pending === mine) {
            pending = null;
            speakNow(text, lang);
          }
        }, 700);
        return;
      }
      pending = null;
      speakNow(text, lang);
    },
    cancel() {
      pending = null;
      synth?.cancel();
    },
  };
}
