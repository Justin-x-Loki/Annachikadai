// Native TTS (Android / iOS) via expo-speech. Same interface and voice choice as tts.web.ts:
// speak() replaces whatever is being spoken, long text is queued sentence by sentence, onEnd fires
// exactly once (spoken to the end, replaced, cancelled or failed), hasVoice() is null until the
// engine has reported its voices.
//
// expo-speech (SDK 58, docs.expo.dev/versions/v58.0.0/sdk/speech): speak() adds to the engine's
// queue; stop() "interrupts current speech and deletes all in queue"; getAvailableVoicesAsync()
// returns { identifier, name, language, quality }. Android's engine can report no voices until it
// has initialised, so the list is fetched again when it is empty.
import type { Language } from '@shared/contracts/types.ts';
import * as Speech from 'expo-speech';

import { NotImplemented } from './recorderShared.ts';
import { LOCALE, norm, pickVoiceBy, speechParts } from './ttsShared.ts';
import type { Tts, TtsSpeakOptions } from './types.ts';

export { NotImplemented };

/** Wait at most this long for the voice list before speaking with the plain locale. */
const VOICE_WAIT_MS = 700;
/** After this many empty voice lists, hasVoice() answers false instead of null. */
const EMPTY_LISTS_BEFORE_FALSE = 2;

export function createTts(): Tts {
  let voices: Speech.Voice[] = [];
  let emptyLists = 0;
  let loading: Promise<void> | null = null;
  let seq = 0; // bumped by every speak()/cancel(); a job only starts if it is still the latest
  let current: { end(): void } | null = null;

  const maxLen =
    typeof Speech.maxSpeechInputLength === 'number' && Speech.maxSpeechInputLength > 0
      ? Math.min(Speech.maxSpeechInputLength, 4000)
      : 4000;

  const loadVoices = (): Promise<void> => {
    loading ??= Speech.getAvailableVoicesAsync()
      .then((v) => {
        voices = v ?? [];
        if (voices.length === 0) emptyLists++;
      })
      .catch(() => {
        emptyLists++;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  };
  void loadVoices();

  const stopEngine = () => Speech.stop().catch(() => {});

  return {
    speak(text: string, lang: Language, opts?: TtsSpeakOptions) {
      if (!text.trim()) {
        opts?.onEnd?.();
        return;
      }
      const my = ++seq;
      current?.end(); // the text this one replaces is cancelled
      let ended = false;
      const job = {
        end() {
          if (ended) return;
          ended = true;
          if (current === job) current = null;
          opts?.onEnd?.();
        },
      };
      current = job;

      void (async () => {
        if (voices.length === 0) {
          await Promise.race([loadVoices(), new Promise((r) => setTimeout(r, VOICE_WAIT_MS))]);
        }
        await stopEngine(); // clear the engine queue before queueing this text
        if (my !== seq || ended) return; // replaced or cancelled meanwhile (end() already ran)
        const voice = pickVoiceBy(voices, lang, (v) => v.language);
        const parts = speechParts(text, maxLen);
        parts.forEach((part, i) => {
          const options: Speech.SpeechOptions = {
            language: voice?.language ?? LOCALE[lang],
            // The last part finishing, or any part failing or being stopped, ends the whole text.
            onStopped: job.end,
            onError: job.end,
          };
          if (voice) options.voice = voice.identifier;
          if (i === parts.length - 1) options.onDone = job.end;
          try {
            Speech.speak(part, options);
          } catch {
            job.end();
          }
        });
        if (parts.length === 0) job.end();
      })();
    },

    cancel() {
      seq++;
      current?.end();
      current = null;
      void stopEngine();
    },

    hasVoice(lang: Language) {
      if (voices.length === 0) {
        if (emptyLists >= EMPTY_LISTS_BEFORE_FALSE) return false;
        void loadVoices();
        return null; // engine has not reported its voices yet
      }
      return voices.some((v) => norm(v.language).startsWith(lang));
    },
  };
}
