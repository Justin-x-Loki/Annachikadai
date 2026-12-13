// On-device voice-activity detection for hands-free listening. Pure: no DOM, no timers, so the
// same code runs in the browser (fed by the AudioWorklet in listeningSession.web.ts) and in Vitest.
//
// Classifier, per frame (~20 ms):
//   speech  <=>  rms > max(minThreshold, noiseFloor * thresholdRatio)
//                and (zcr <= zcrMax  or  rms > noiseFloor * loudRatio)
//   The zero-crossing rate rejects hiss / fan noise that is a little louder than the floor but has no
//   voiced (low-frequency) energy. The noise floor adapts while nothing is being said: it follows a
//   quieter room quickly and a louder room slowly, and it is frozen while someone speaks.
//
// State machine over frames:
//   silence --(onsetMs of consecutive speech frames)--> speech            emits 'start'
//   speech  --(hangoverMs of non-speech)-------------> silence           emits 'utterance' | 'discard'
//   speech  --(maxUtteranceMs reached)----------------> silence          emits 'utterance' (reason 'max')
// Every utterance carries preRollMs of audio from before the onset, so the first syllable is kept.
// An utterance with less than minUtteranceMs of speech is discarded ('too_short'). A sound whose
// loudness hardly varies (a fan, a mixer grinder, a TV carrier) is discarded ('stationary') and lifts
// the noise floor, so steady noise cannot keep sending 15-second clips to the server.

export interface VadConfig {
  preRollMs: number;
  hangoverMs: number;
  maxUtteranceMs: number;
  minUtteranceMs: number;
  /** Consecutive speech needed before an utterance opens. */
  onsetMs: number;
  /** Speech when rms exceeds the noise floor by this factor (3 = about +9.5 dB). */
  thresholdRatio: number;
  /** Absolute lower bound of the threshold (RMS, 0..1), so a silent room never triggers. */
  minThreshold: number;
  /** Above floor * loudRatio a frame is speech whatever its zero-crossing rate. */
  loudRatio: number;
  /** Zero crossings per sample above which a quiet frame is treated as hiss, not voice. */
  zcrMax: number;
  initialNoiseFloor: number;
  /** Per-frame smoothing of the noise floor when the room gets louder / quieter. */
  floorRise: number;
  floorFall: number;
  /** Trailing silence kept at the end of an utterance. */
  tailMs: number;
  /** Coefficient of variation of frame loudness below which an utterance is steady noise. */
  stationaryCv: number;
}

export const DEFAULT_VAD_CONFIG: VadConfig = {
  preRollMs: 300,
  hangoverMs: 700,
  maxUtteranceMs: 15_000,
  minUtteranceMs: 350,
  onsetMs: 60,
  thresholdRatio: 3,
  minThreshold: 0.006,
  loudRatio: 8,
  zcrMax: 0.3,
  initialNoiseFloor: 0.003,
  floorRise: 0.01,
  floorFall: 0.2,
  tailMs: 200,
  stationaryCv: 0.18,
};

export interface FrameFeatures {
  rms: number;
  /** Zero crossings per sample, 0..1. */
  zcr: number;
}

export function frameFeatures(frame: ArrayLike<number>): FrameFeatures {
  const n = frame.length;
  if (n === 0) return { rms: 0, zcr: 0 };
  let sum = 0;
  let crossings = 0;
  let prev = frame[0] as number;
  for (let i = 0; i < n; i++) {
    const s = frame[i] as number;
    sum += s * s;
    if ((s >= 0) !== (prev >= 0)) crossings++;
    prev = s;
  }
  return { rms: Math.sqrt(sum / n), zcr: crossings / n };
}

export type VadEvent =
  | { type: 'start' }
  | { type: 'utterance'; samples: Float32Array; durationMs: number; speechMs: number; reason: 'silence' | 'max' }
  | { type: 'discard'; reason: 'too_short' | 'stationary' | 'suppressed' };

export type VadPhase = 'silence' | 'speech';

interface Frame {
  data: Float32Array;
  ms: number;
  rms: number;
  speech: boolean;
}

export interface Vad {
  /** Feed one frame (any length; ~20 ms is ideal). `features` may come precomputed from the worklet. */
  push(frame: Float32Array, features?: FrameFeatures): VadEvent[];
  /** While suppressed, frames are ignored and an utterance in progress is dropped. */
  setSuppressed(on: boolean): VadEvent[];
  reset(): void;
  readonly phase: VadPhase;
  readonly noiseFloor: number;
  /** 0..1 meter value of the last frame. */
  readonly level: number;
}

const sumMs = (frames: readonly Frame[]): number => frames.reduce((n, f) => n + f.ms, 0);

function concat(frames: readonly Frame[]): Float32Array {
  const total = frames.reduce((n, f) => n + f.data.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const f of frames) {
    out.set(f.data, off);
    off += f.data.length;
  }
  return out;
}

export function createVad(sampleRate: number, config: Partial<VadConfig> = {}): Vad {
  const cfg: VadConfig = { ...DEFAULT_VAD_CONFIG, ...config };
  let floor = cfg.initialNoiseFloor;
  let phase: VadPhase = 'silence';
  let suppressed = false;
  let level = 0;
  /** silence: the pre-roll ring (oldest first). */
  let ring: Frame[] = [];
  /** silence: consecutive speech frames that may become an onset. */
  let onset: Frame[] = [];
  /** speech: everything since the pre-roll. */
  let utt: Frame[] = [];
  let uttMs = 0;
  let speechMs = 0;
  let silentMs = 0;

  const isSpeech = (f: FrameFeatures): boolean => {
    const threshold = Math.max(cfg.minThreshold, floor * cfg.thresholdRatio);
    if (f.rms <= threshold) return false;
    return f.zcr <= cfg.zcrMax || f.rms > floor * cfg.loudRatio;
  };

  const adaptFloor = (rms: number): void => {
    const a = rms > floor ? cfg.floorRise : cfg.floorFall;
    floor = floor + (rms - floor) * a;
    if (floor < 1e-5) floor = 1e-5;
  };

  const pushRing = (f: Frame): void => {
    ring.push(f);
    while (ring.length > 1 && sumMs(ring) - (ring[0] as Frame).ms >= cfg.preRollMs) ring.shift();
  };

  const toSilence = (): void => {
    phase = 'silence';
    ring = [];
    onset = [];
    utt = [];
    uttMs = speechMs = silentMs = 0;
  };

  const finish = (reason: 'silence' | 'max'): VadEvent => {
    // Keep at most tailMs of the trailing silence.
    let drop = Math.max(0, silentMs - cfg.tailMs);
    const frames = [...utt];
    while (drop > 0 && frames.length > 0) {
      const last = frames[frames.length - 1] as Frame;
      if (last.ms > drop) break;
      frames.pop();
      drop -= last.ms;
    }
    const spoken = speechMs;
    const voiced = utt.filter((f) => f.speech);
    toSilence();
    if (spoken < cfg.minUtteranceMs) return { type: 'discard', reason: 'too_short' };
    const mean = voiced.reduce((n, f) => n + f.rms, 0) / Math.max(1, voiced.length);
    const variance = voiced.reduce((n, f) => n + (f.rms - mean) ** 2, 0) / Math.max(1, voiced.length);
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;
    if (voiced.length >= 10 && cv < cfg.stationaryCv) {
      // Steady noise, not a voice: learn it as the new floor.
      floor = Math.max(floor, mean * 0.9);
      return { type: 'discard', reason: 'stationary' };
    }
    const samples = concat(frames);
    return { type: 'utterance', samples, durationMs: Math.round((samples.length / sampleRate) * 1000), speechMs: Math.round(spoken), reason };
  };

  return {
    get phase() {
      return phase;
    },
    get noiseFloor() {
      return floor;
    },
    get level() {
      return level;
    },

    push(data, features) {
      const feat = features ?? frameFeatures(data);
      level = Math.min(1, feat.rms * 4);
      if (suppressed) return [];
      const ms = (data.length / sampleRate) * 1000;
      const speech = isSpeech(feat);
      const f: Frame = { data, ms, rms: feat.rms, speech };
      const out: VadEvent[] = [];

      if (phase === 'silence') {
        if (!speech) {
          adaptFloor(feat.rms);
          for (const o of onset) pushRing(o);
          onset = [];
          pushRing(f);
          return out;
        }
        onset.push(f);
        if (sumMs(onset) < cfg.onsetMs) return out;
        phase = 'speech';
        utt = [...ring, ...onset];
        uttMs = sumMs(utt);
        speechMs = sumMs(onset);
        silentMs = 0;
        ring = [];
        onset = [];
        out.push({ type: 'start' });
        if (uttMs >= cfg.maxUtteranceMs) out.push(finish('max'));
        return out;
      }

      // speech
      utt.push(f);
      uttMs += ms;
      if (speech) {
        speechMs += ms;
        silentMs = 0;
      } else {
        silentMs += ms;
      }
      if (silentMs >= cfg.hangoverMs) out.push(finish('silence'));
      else if (uttMs >= cfg.maxUtteranceMs) out.push(finish('max'));
      return out;
    },

    setSuppressed(on) {
      if (on === suppressed) return [];
      suppressed = on;
      if (!on) return [];
      const wasSpeaking = phase === 'speech';
      toSilence();
      level = 0;
      return wasSpeaking ? [{ type: 'discard', reason: 'suppressed' }] : [];
    },

    reset() {
      toSilence();
      level = 0;
    },
  };
}

/**
 * Cuts a stream of arbitrary-length chunks into frames of exactly `frameLen` samples (the
 * ScriptProcessor fallback delivers 1024- or 4096-sample buffers).
 */
export function createFramer(frameLen: number, onFrame: (frame: Float32Array) => void): (chunk: Float32Array) => void {
  let buf = new Float32Array(frameLen);
  let n = 0;
  return (chunk) => {
    for (let i = 0; i < chunk.length; i++) {
      buf[n++] = chunk[i] as number;
      if (n === frameLen) {
        onFrame(buf);
        buf = new Float32Array(frameLen);
        n = 0;
      }
    }
  };
}
