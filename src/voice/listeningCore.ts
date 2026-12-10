// Hands-free listening controller, platform-neutral. The microphone (FrameSource), the WAV encoder
// and the wake word engine are injected, so the whole state machine is unit-tested with fake frames
// and fake timers. listeningSession.web.ts wires the real AudioWorklet source.
//
//  start() ── wake word active? ──yes──> armed ──(wake)──> listening window (one utterance + follow-up)
//                                └─no──> listening
//  listening ──speech──> hearing ──end of utterance──> sending ──onUtterance resolved──> listening
//  any mic state ──TTS starts──> speaking ──TTS ends + echoTailMs──> listening
//  listening ──sleepAfterMs without an utterance──> asleep (mic released)        [no wake word]
//  listening ──followUpMs without speech──> armed (mic released)                 [wake word]
// Nothing reaches onUtterance unless the VAD heard speech: silence costs nothing on the server.
import type { RecorderError, ListeningState } from './types.ts';
import { createVad, type FrameFeatures, type Vad, type VadConfig } from './vad.ts';
import { getVoiceActivity, onVoiceActivity, type VoiceActivityState } from './voiceActivity.ts';
import type { WakeWordEngine } from './wakeWord.ts';

export const SLEEP_AFTER_MS = 25_000;
export const FOLLOW_UP_MS = 8_000;
export const ECHO_TAIL_MS = 300;

/** A live microphone that delivers mono float frames (~20 ms). */
export interface FrameSource {
  start(onFrame: (frame: Float32Array, sampleRate: number, features?: FrameFeatures) => void): Promise<void>;
  stop(): void;
}

export interface ListeningOptions {
  /** Same callback (and same 16 kHz mono WAV) as TalkButton's onAudio. */
  onUtterance(wav: Blob): void | Promise<void>;
  onState?(state: ListeningState): void;
  /** 0..1 input level, for a meter. */
  onLevel?(level: number): void;
  onError?(code: RecorderError | 'failed', cause?: unknown): void;
  sleepAfterMs?: number;
  followUpMs?: number;
  echoTailMs?: number;
  vad?: Partial<VadConfig>;
}

export interface ListeningDeps {
  source: FrameSource;
  encode(samples: Float32Array, sampleRate: number): Blob;
  /** Null or an inactive engine = no wake word. */
  wake?: WakeWordEngine | null;
  activity?: { get(): VoiceActivityState; subscribe(cb: (s: VoiceActivityState) => void): () => void };
}

export interface ListeningSession {
  readonly state: ListeningState;
  /** Off/asleep -> listening (or armed with a wake word). */
  start(): Promise<void>;
  stop(): void;
  /** Off/asleep -> start; anything else -> stop. */
  toggle(): Promise<void>;
  /** Open a listening window now, as if the wake word was heard (armed or asleep only). */
  wakeNow(): Promise<void>;
  subscribe(cb: (state: ListeningState) => void): () => void;
  dispose(): void;
}

const MIC_STATES: ReadonlySet<ListeningState> = new Set(['listening', 'hearing', 'sending', 'speaking']);

export function createListeningCore(opts: ListeningOptions, deps: ListeningDeps): ListeningSession {
  const sleepAfterMs = opts.sleepAfterMs ?? SLEEP_AFTER_MS;
  const followUpMs = opts.followUpMs ?? FOLLOW_UP_MS;
  const echoTailMs = opts.echoTailMs ?? ECHO_TAIL_MS;
  const activity = deps.activity ?? { get: getVoiceActivity, subscribe: onVoiceActivity };
  const wake = deps.wake && deps.wake.active ? deps.wake : null;

  let state: ListeningState = 'off';
  let vad: Vad | null = null;
  let sampleRate = 0;
  let micOpen = false;
  let sending = false;
  let tailUntil = 0;
  let tailTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let gen = 0; // bumped by stop(): late callbacks of an older run are ignored
  const subs = new Set<(s: ListeningState) => void>();
  let offWake: (() => void) | null = null;

  const setState = (s: ListeningState): void => {
    if (s === state) return;
    state = s;
    opts.onState?.(s);
    subs.forEach((cb) => cb(s));
  };

  const clearIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
  };

  /** Suppressed while the app speaks (+ tail), while the button is held, and while sending. */
  const suppressed = (): boolean => {
    const a = activity.get();
    return a.ttsSpeaking || a.manualCapture || sending || Date.now() < tailUntil;
  };

  const syncSuppression = (): void => {
    if (!vad) return;
    vad.setSuppressed(suppressed());
  };

  /** Back to plain listening after a turn, with the right idle timer. */
  const toListening = (): void => {
    if (!micOpen) return;
    setState('listening');
    clearIdle();
    const my = gen;
    if (wake) {
      idleTimer = setTimeout(() => {
        if (my !== gen || state !== 'listening') return;
        closeMic();
        setState('armed');
      }, followUpMs);
    } else {
      idleTimer = setTimeout(() => {
        if (my !== gen || state !== 'listening') return;
        closeMic();
        setState('asleep');
      }, sleepAfterMs);
    }
  };

  const handleUtterance = async (samples: Float32Array): Promise<void> => {
    const my = gen;
    sending = true;
    syncSuppression();
    setState('sending');
    try {
      await opts.onUtterance(deps.encode(samples, sampleRate));
    } catch (e) {
      opts.onError?.('failed', e);
    } finally {
      if (my === gen) {
        sending = false;
        syncSuppression();
        if (micOpen) {
          if (activity.get().ttsSpeaking) setState('speaking');
          else toListening();
        }
      }
    }
  };

  const onFrame = (frame: Float32Array, rate: number, features?: FrameFeatures): void => {
    if (!micOpen) return;
    if (!vad || rate !== sampleRate) {
      sampleRate = rate;
      vad = createVad(rate, opts.vad);
    }
    syncSuppression();
    const events = vad.push(frame, features);
    opts.onLevel?.(suppressed() ? 0 : vad.level);
    for (const e of events) {
      if (e.type === 'start') {
        clearIdle();
        setState('hearing');
      } else if (e.type === 'utterance') {
        void handleUtterance(e.samples);
      } else if (state === 'hearing') {
        toListening();
      }
    }
  };

  /** The mic start in progress, if any. Starts are serialised: one FrameSource holds one stream, so a
   *  second start() while the first is pending (double tap on "asleep", stop + start during the
   *  permission prompt) would overwrite the first stream and leave it running (mic never released). */
  let opening: Promise<boolean> | null = null;

  async function openMicNow(my: number): Promise<boolean> {
    if (my !== gen) return false;
    micOpen = true;
    try {
      await deps.source.start(onFrame);
    } catch (e) {
      if (my !== gen) return false; // a newer run owns micOpen now
      micOpen = false;
      const code = (e as { code?: RecorderError } | null)?.code;
      opts.onError?.(code ?? 'failed', e);
      return false;
    }
    if (my !== gen) {
      deps.source.stop();
      return false;
    }
    return true;
  }

  function openMic(): Promise<boolean> {
    const my = gen;
    const prev = opening;
    const p = prev ? prev.then(() => openMicNow(my), () => openMicNow(my)) : openMicNow(my);
    opening = p;
    const done = (): void => {
      if (opening === p) opening = null;
    };
    p.then(done, done);
    return p;
  }

  function closeMic(): void {
    clearIdle();
    if (micOpen) deps.source.stop();
    micOpen = false;
    vad?.reset();
    opts.onLevel?.(0);
  }

  const offActivity = activity.subscribe((a) => {
    if (!micOpen) return;
    if (a.ttsSpeaking) {
      if (tailTimer) clearTimeout(tailTimer);
      tailTimer = null;
      tailUntil = 0;
      syncSuppression();
      if (state === 'listening' || state === 'hearing') {
        clearIdle();
        setState('speaking');
      }
      return;
    }
    // TTS ended or the button was released: keep ignoring the mic for the echo tail.
    tailUntil = Date.now() + echoTailMs;
    syncSuppression();
    if (tailTimer) clearTimeout(tailTimer);
    const my = gen;
    tailTimer = setTimeout(() => {
      tailTimer = null;
      if (my !== gen) return;
      syncSuppression();
      if (state === 'speaking' && !sending && !activity.get().ttsSpeaking) toListening();
    }, echoTailMs);
  });

  const openWindow = async (): Promise<void> => {
    if (state !== 'armed' && state !== 'asleep') return;
    if (micOpen || opening) return; // already opening (double tap / wake word fired twice)
    if (await openMic()) toListening();
  };

  const session: ListeningSession = {
    get state() {
      return state;
    },

    async start() {
      if (state === 'asleep') return openWindow();
      if (state !== 'off') return;
      const my = gen;
      if (wake) {
        offWake = wake.onWake(() => void openWindow());
        try {
          await wake.start();
        } catch (e) {
          offWake?.();
          offWake = null;
          if (my === gen) opts.onError?.('failed', e);
          return;
        }
        if (my !== gen) return;
        setState('armed');
        return;
      }
      setState('listening');
      if (await openMic()) toListening();
      else if (my === gen) setState('off');
    },

    stop() {
      gen++;
      sending = false;
      if (tailTimer) clearTimeout(tailTimer);
      tailTimer = null;
      tailUntil = 0;
      closeMic();
      vad = null;
      if (offWake) {
        offWake();
        offWake = null;
        void wake?.stop().catch(() => {});
      }
      setState('off');
    },

    async toggle() {
      if (state === 'off' || state === 'asleep') await session.start();
      else session.stop();
    },

    wakeNow: openWindow,

    subscribe(cb) {
      subs.add(cb);
      return () => {
        subs.delete(cb);
      };
    },

    dispose() {
      session.stop();
      offActivity();
      subs.clear();
      void wake?.release?.().catch(() => {});
    },
  };
  return session;
}

/** True while the session holds the microphone. */
export function isMicState(s: ListeningState): boolean {
  return MIC_STATES.has(s);
}
