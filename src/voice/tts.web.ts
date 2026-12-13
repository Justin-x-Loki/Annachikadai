// Web TTS: Sarvam bulbul through the `tts` Edge Function, played with an <audio> element.
// Same voice on every device, Tamil and Hindi included. If Sarvam is slow (> 6 s), fails, or the
// browser refuses to play, the same text is spoken by the browser voice (browserTts.ts) instead,
// so the counter never goes silent.
import type { Language } from '@shared/contracts/types.ts';

import { fetchSpeech, SPEECH_TIMEOUT_MS } from '@/lib/voice';

import { createBrowserTts, NotImplemented } from './browserTts.ts';
import type { Tts, TtsSpeakOptions } from './types.ts';
import { isSpeechMuted, registerSpeechStopper, ttsStarted } from './voiceActivity.ts';

export { NotImplemented };

/** Short phrases repeat a lot ("Bill 1 closed"); keep their audio instead of paying for it again. */
const CACHE_LIMIT = 40;

export function createTts(): Tts {
  const browser = createBrowserTts();
  const cache = new Map<string, Blob>();
  let seq = 0;
  let current: {
    ctrl: AbortController;
    audio?: HTMLAudioElement;
    url?: string;
    end: () => void;
  } | null = null;

  const remember = (key: string, blob: Blob) => {
    cache.delete(key);
    cache.set(key, blob);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  };

  // Stops what is playing or loading and reports it as ended.
  const stop = () => {
    const c = current;
    current = null;
    if (!c) return;
    c.ctrl.abort();
    if (c.audio) {
      c.audio.onended = null;
      c.audio.onerror = null;
      c.audio.pause();
    }
    if (c.url) URL.revokeObjectURL(c.url);
    c.end();
  };

  const speak = (text: string, lang: Language, opts?: TtsSpeakOptions) => {
    seq++;
    stop();
    browser.cancel();
    if (!text.trim() || isSpeechMuted()) {
      opts?.onEnd?.(); // "No talkback": nothing is spoken, callers carry on as if it ended
      return;
    }
    const mine = seq;
    let ended = false;
    let endActivity: (() => void) | null = null; // hands-free listening pauses while this plays
    const end = () => {
      if (ended) return;
      ended = true;
      endActivity?.();
      opts?.onEnd?.();
    };
    const ctrl = new AbortController();
    const me = { ctrl, end } as NonNullable<typeof current>;
    current = me;
    const timer = setTimeout(() => ctrl.abort(), SPEECH_TIMEOUT_MS);

    const fallBack = () => {
      if (mine !== seq) return; // replaced or cancelled meanwhile: already ended
      if (me.url) URL.revokeObjectURL(me.url);
      current = null;
      browser.speak(text, lang, { onEnd: end });
    };

    (async () => {
      const key = `${lang}|${text}`;
      const blob = cache.get(key) ?? (await fetchSpeech(text, lang, ctrl.signal));
      remember(key, blob);
      clearTimeout(timer);
      if (mine !== seq) return;
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      me.audio = audio;
      me.url = url;
      audio.onended = () => {
        if (mine !== seq) return;
        current = null;
        URL.revokeObjectURL(url);
        end();
      };
      audio.onerror = fallBack;
      await audio.play(); // rejects when autoplay is blocked: the browser voice tries instead
      if (mine === seq && !ended) endActivity = ttsStarted();
    })().catch(() => {
      clearTimeout(timer);
      fallBack();
    });
  };

  const cancel = () => {
    seq++;
    stop();
    browser.cancel();
  };
  registerSpeechStopper(cancel);

  return {
    speak,
    cancel,
    // Sarvam speaks Tamil, Hindi and English on every device.
    hasVoice: () => true,
  };
}
