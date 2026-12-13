// Native TTS: the device voice through expo-speech (bundled in Expo Go). Same exports as tts.web.ts.
// Honours "No talkback", registers with Stop speaking, and pauses hands-free listening while it talks.
// eslint-disable-next-line import/no-unresolved -- installed and typed; the lint resolver misses it
import * as Speech from 'expo-speech';

import type { Language } from '@shared/contracts/types.ts';

import { NotImplemented } from './recorderShared.ts';
import type { Tts, TtsSpeakOptions } from './types.ts';
import { isSpeechMuted, registerSpeechStopper, ttsStarted } from './voiceActivity.ts';

export { NotImplemented };

const LOCALE: Record<Language, string> = { ta: 'ta-IN', hi: 'hi-IN', en: 'en-IN' };

export function createTts(): Tts {
  let voices: Speech.Voice[] | null = null;
  Speech.getAvailableVoicesAsync()
    .then((v) => {
      voices = v;
    })
    .catch(() => {
      voices = [];
    });

  let seq = 0;
  let endCurrent: (() => void) | null = null;

  const stop = () => {
    const end = endCurrent;
    endCurrent = null;
    void Speech.stop().catch(() => {});
    end?.();
  };

  const speak = (text: string, lang: Language, opts?: TtsSpeakOptions) => {
    seq++;
    stop();
    if (!text.trim() || isSpeechMuted()) {
      opts?.onEnd?.(); // "No talkback": nothing is spoken, callers carry on as if it ended
      return;
    }
    const mine = seq;
    let ended = false;
    let endActivity: (() => void) | null = null;
    const end = () => {
      if (ended) return;
      ended = true;
      endActivity?.();
      if (endCurrent === end) endCurrent = null;
      opts?.onEnd?.();
    };
    endCurrent = end;

    const max = Speech.maxSpeechInputLength;
    const body = Number.isFinite(max) && text.length > max ? text.slice(0, max) : text;
    Speech.speak(body, {
      language: LOCALE[lang],
      onStart: () => {
        if (mine === seq && !ended && !endActivity) endActivity = ttsStarted();
      },
      onDone: end,
      onStopped: end,
      onError: end,
    });
  };

  const cancel = () => {
    seq++;
    stop();
  };
  registerSpeechStopper(cancel);

  return {
    speak,
    cancel,
    hasVoice(lang) {
      if (voices === null) return null;
      if (voices.length === 0) return lang === 'en';
      return voices.some((v) => v.language.replace('_', '-').toLowerCase().startsWith(lang));
    },
  };
}
