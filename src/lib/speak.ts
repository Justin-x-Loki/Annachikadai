// One shared text-to-speech voice for short UI lines (language greetings) outside the voice loop.
// Uses the voice track's TTS helper (`@/voice/tts`: Sarvam with the browser voice as fallback).
import type { Language } from '@shared/contracts/types.ts';

import { createTts } from '@/voice/tts';
import type { Tts } from '@/voice/types.ts';

let tts: Tts | null | undefined;

function get(): Tts | null {
  if (tts === undefined) {
    try {
      tts = createTts();
    } catch {
      tts = null;
    }
  }
  return tts;
}

/** Speaks `text` in `lang`, replacing anything this helper is still saying. Never throws. */
export function speakLine(text: string, lang: Language): void {
  try {
    get()?.speak(text, lang);
  } catch {
    /* no audio: the screen still works */
  }
}

export function stopSpeaking(): void {
  try {
    get()?.cancel();
  } catch {
    /* ignore */
  }
}
