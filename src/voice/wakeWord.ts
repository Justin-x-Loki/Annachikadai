// Pluggable wake word ("Hey Annachi"). Platform-neutral contract + the no-op default.
// The Porcupine Web adapter lives in wakeWordLoader.web.ts and is loaded dynamically, only when
// EXPO_PUBLIC_PICOVOICE_ACCESS_KEY is set AND public/wake/hey-annachi.ppn is served. See docs/hands-free.md.

export interface WakeWordEngine {
  /** 'none' for the no-op engine. */
  readonly name: string;
  /** False for the no-op engine: the listening session then listens directly (no armed state). */
  readonly active: boolean;
  /** Starts on-device detection. No audio leaves the device. */
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Fires each time the wake word is heard. Returns an unsubscribe function. */
  onWake(cb: () => void): () => void;
  /** Frees the engine (workers, WASM). Optional. */
  release?(): Promise<void>;
}

export function createNoopWakeWord(): WakeWordEngine {
  return {
    name: 'none',
    active: false,
    start: async () => {},
    stop: async () => {},
    onWake: () => () => {},
  };
}

/** Served paths (public/wake/*), relative to the site root. */
export const WAKE_KEYWORD_PATH = '/wake/hey-annachi.ppn';
export const WAKE_MODEL_PATH = '/wake/porcupine_params.pv';
export const WAKE_LABEL = 'Hey Annachi';

/** Static dot access so Expo inlines it at build time. Empty string when not set. */
export function picovoiceAccessKey(): string {
  return (process.env.EXPO_PUBLIC_PICOVOICE_ACCESS_KEY ?? '').trim();
}
