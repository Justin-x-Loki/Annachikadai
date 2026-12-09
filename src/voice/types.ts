// Voice I/O contracts (Wave 0). Implemented by task 1D:
// recorder.web.ts / recorder.native.ts, tts.web.ts / tts.native.ts, TalkButton.tsx.
import type { Language } from '@shared/contracts/types.ts';

export type TalkState = 'idle' | 'listening' | 'thinking' | 'done' | 'error';

/**
 * A finished 16 kHz mono 16-bit WAV. On web this is a real `Blob` (type `audio/wav`); on native
 * React Native's Blob cannot be built from bytes, so the recorder returns a plain object with the
 * same three members. Consumers only use these.
 */
export interface WavClip {
  readonly size: number;
  readonly type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface TalkButtonProps {
  /** Called on release with a 16 kHz mono WAV. */
  onAudio(wav: WavClip): void | Promise<void>;
  /** Optional typed fallback submit (OB-15). */
  onText?(text: string): void | Promise<void>;
  /** Fires the moment the button (or space bar) goes down, before recording starts.
   *  Screens use it to stop text-to-speech so the echo is not recorded or talked over. */
  onPressStart?(): void;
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
}

export interface Recorder {
  /** Resolves once the mic is live (< 100 ms after permission is granted). */
  start(): Promise<void>;
  /** Stops and returns a 16 kHz mono WAV. */
  stop(): Promise<WavClip>;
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
