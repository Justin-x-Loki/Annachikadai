// Browser TTS via speechSynthesis. Voice choice: the requested language first, then
// ta-IN -> hi-IN -> en-IN, then any en-* voice, then the browser default.
import type { Language } from '@shared/contracts/types.ts';

import { NotImplemented } from './recorderShared.ts';
import { LOCALE, norm, pickVoiceBy, SPLIT_ABOVE_CHARS, splitSentences } from './ttsShared.ts';
import type { Tts, TtsSpeakOptions } from './types.ts';

export { NotImplemented };

export { splitSentences };

/** Pure voice picker (exported for tests). */
export function pickVoice(voices: readonly SpeechSynthesisVoice[], lang: Language): SpeechSynthesisVoice | null {
  return pickVoiceBy(voices, lang, (v) => v.lang);
}

export function createTts(): Tts {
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
    const parts = text.length > SPLIT_ABOVE_CHARS ? splitSentences(text) : [text];
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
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
      if (opts?.onEnd) {
        // The last sentence ending, or any sentence failing or being cancelled, ends the whole text.
        if (i === parts.length - 1) u.onend = end;
        u.onerror = end;
      }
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
