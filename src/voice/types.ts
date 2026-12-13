// Voice I/O contracts (Wave 0). Implemented by task 1D:
// recorder.web.ts / recorder.native.ts, tts.web.ts / tts.native.ts, TalkButton.tsx.
import type { Language } from '@shared/contracts/types.ts';

export type TalkState = 'idle' | 'listening' | 'thinking' | 'done' | 'error';

export interface TalkButtonProps {
  /** Called on release with a 16 kHz mono WAV. */
  onAudio(wav: Blob): void | Promise<void>;
  /** Optional typed fallback submit (OB-15). */
  onText?(text: string): void | Promise<void>;
  /** Fires the moment the button (or space bar) goes down, before recording starts.
   *  Screens use it to stop text-to-speech so the echo is not recorded or talked over. */
  onPressStart?(): void;
  /** Optional: a pointer press released within TAP_MS (too short to be speech) calls this instead of
   *  sending audio or showing the "too short" hint. Left out, a short press behaves exactly as before. */
  onTap?(): void;
  /** Driven by the parent while the voice call is in flight. */
  busy?: boolean;
  disabled?: boolean;
  /** Enable space-bar hold on desktop. Default true. */
  spaceBarHold?: boolean;
  label?: string;
  /** Web: open the mic ahead of the first hold when permission is already granted. */
  prewarm?: boolean;
  /** Shorter button for docks where vertical space is tight. */
  compact?: boolean;
  /** Leave out the "or hold Space" line (the desktop dock shows its own key cap). */
  hideSpaceHint?: boolean;
  /** Hands-free listening state (useListeningSession). When set and not 'off', the idle button shows
   *  it instead of "Hold to talk". Hold-to-talk keeps working exactly as before. */
  handsFree?: ListeningState;
  /** 0..1 input level from the listening session, shown on the meter while hands-free. */
  handsFreeLevel?: number;
  /** UI-language strings for the button's own texts. src/voice stays UI-language-agnostic: the
   *  screen passes translated strings in (see `useTalkTexts` in src/ui). Missing keys fall back to English. */
  texts?: Partial<TalkButtonTexts>;
}

/** Every text TalkButton shows on its own (its idle label is the separate `label` prop). */
export interface TalkButtonTexts {
  listeningRelease: string;
  thinking: string;
  done: string;
  stopped15: string;
  orHold: string;
  space: string;
  typeHere: string;
  send: string;
  errPermission: string;
  errNoDevice: string;
  errInsecure: string;
  errUnsupported: string;
  errTooLong: string;
  errTooShort: string;
  errFailed: string;
  hfArmed: string;
  hfListening: string;
  hfHearing: string;
  hfSending: string;
  hfSpeaking: string;
  hfAsleep: string;
}

/**
 * Hands-free listening session state.
 *  off: not started.  armed: wake word engine listening on-device, nothing is captured or sent.
 *  listening: mic open, waiting for speech.  hearing: an utterance is being captured.
 *  sending: the utterance went to onUtterance and has not resolved yet.
 *  speaking: the app's own text-to-speech is playing (detection paused).
 *  asleep: no utterance for 25 s, mic released; toggle again (or tap) to resume.
 */
export type ListeningState = 'off' | 'armed' | 'listening' | 'hearing' | 'sending' | 'speaking' | 'asleep';

export interface Recorder {
  /** Resolves once the mic is live (< 100 ms after permission is granted). */
  start(): Promise<void>;
  /** Stops and returns a 16 kHz mono WAV. */
  stop(): Promise<Blob>;
  cancel(): void;
  /** 0..1 input level for the meter. */
  onLevel(cb: (level: number) => void): () => void;
  readonly maxDurationMs: number; // 15 000
}

export type RecorderError = 'permission_denied' | 'no_device' | 'unsupported' | 'too_long';

export interface TtsSpeakOptions {
  /** Called once when the text has been spoken to the end, was cancelled, or failed. */
  onEnd?(): void;
}

export interface Tts {
  /** Replaces whatever is being spoken. Long text is spoken sentence by sentence. */
  speak(text: string, lang: Language, opts?: TtsSpeakOptions): void;
  cancel(): void;
  /** Whether the device has a voice for this language; null when not known (yet). */
  hasVoice?(lang: Language): boolean | null;
}

export const MAX_RECORDING_MS = 15_000;
export const WAV_SAMPLE_RATE = 16_000;
