// Native recorder (Android / iOS): expo-audio AudioStream -> float32 PCM -> 16 kHz mono 16-bit WAV.
//
// Same exports and the same output contract as recorder.web.ts: stop() returns the bytes
// `floatToWav16k` produces (44-byte header + PCM16, 16 kHz, mono), onLevel gets rms * 4 per buffer,
// recording stops itself at MAX_RECORDING_MS and onAutoStop fires; stop() still returns the audio.
//
// Differences from web, on purpose:
//   - No warm stream. A fresh AudioStream is opened on every start() and released on stop()/cancel(),
//     so the Android "mic in use" indicator is only on while the button is held. warm() only checks
//     permission (nothing to pre-open).
//   - React Native's Blob cannot be built from bytes, so stop() returns a WavClip (size, type,
//     arrayBuffer()) instead of a Blob. src/lib/voice.ts only uses those members.
//
// API (SDK 58, docs.expo.dev/versions/v58.0.0/sdk/audio): `new audioModule.AudioStream({ sampleRate,
// channels, encoding })` is what `useAudioStream` does internally; buffers arrive on the
// 'audioStreamBuffer' event as { data: ArrayBuffer, sampleRate, channels, timestamp }.
import {
  AudioModule,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  type AudioStream,
  type AudioStreamBuffer,
} from 'expo-audio';

import {
  NotImplemented,
  RecorderException,
  type PermissionDeniedCause,
  type WebRecorder,
} from './recorderShared.ts';
import { MAX_RECORDING_MS, WAV_SAMPLE_RATE } from './types.ts';
import { bufferToMono, floatToWav16k, rms, wavClip } from './wav.ts';

export { NotImplemented, RecorderException };
export type { WebRecorder };

// Plain alias: eslint's import/namespace rule mistakes the re-exported native module for a namespace.
const audioModule: typeof AudioModule = AudioModule;

/** Kept for parity with recorder.web.ts (native does not keep the mic warm). */
export const WARM_IDLE_MS = 20_000;

/** How long stop() keeps accepting buffers that were captured before the stream stopped. */
const DRAIN_MS = 80;

export function isRecorderSupported(): boolean {
  return typeof audioModule?.AudioStream === 'function';
}

export interface WarmRecorder extends WebRecorder {
  warm(): Promise<void>;
}

async function ensurePermission(): Promise<void> {
  let res = await getRecordingPermissionsAsync();
  if (!res.granted && res.canAskAgain) res = await requestRecordingPermissionsAsync();
  if (!res.granted) {
    const cause: PermissionDeniedCause = { canAskAgain: res.canAskAgain };
    throw new RecorderException('permission_denied', cause);
  }
}

export function createRecorder(): WarmRecorder {
  let stream: AudioStream | null = null;
  let sub: { remove(): void } | null = null;
  let recording = false;
  let collecting = false; // true while recording and during the short drain after stop
  let chunks: Float32Array[] = [];
  let sampleRate = WAV_SAMPLE_RATE;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  let stashed: Promise<Float32Array> | null = null; // samples captured by the 15 s auto-stop
  let token = 0; // bumped by cancel()/dispose() so an in-flight start() aborts
  const levelCbs = new Set<(l: number) => void>();
  const autoStopCbs = new Set<() => void>();

  function release() {
    const s = stream;
    stream = null;
    sub?.remove();
    sub = null;
    if (!s) return;
    try {
      if (s.isStreaming) s.stop();
    } catch {
      /* already stopped */
    }
    try {
      s.release();
    } catch {
      /* already released */
    }
  }

  function open(): AudioStream {
    const s = new audioModule.AudioStream({ sampleRate: WAV_SAMPLE_RATE, channels: 1, encoding: 'float32' });
    sub = s.addListener('audioStreamBuffer', (buf: AudioStreamBuffer) => {
      if (!collecting) return;
      const mono = bufferToMono(buf);
      if (buf.sampleRate) sampleRate = buf.sampleRate;
      chunks.push(mono);
      if (recording) {
        const level = Math.min(1, rms(mono) * 4);
        levelCbs.forEach((cb) => cb(level));
      }
    });
    return s;
  }

  /** Stop capture, let in-flight buffers land, and return the collected samples. */
  async function halt(): Promise<Float32Array> {
    if (maxTimer) clearTimeout(maxTimer);
    maxTimer = null;
    const wasRecording = recording;
    recording = false;
    if (wasRecording && stream) {
      try {
        stream.stop();
      } catch {
        /* ignore */
      }
      await new Promise((r) => setTimeout(r, DRAIN_MS));
    }
    collecting = false;
    release();
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const all = new Float32Array(total);
    let off = 0;
    for (const c of chunks) {
      all.set(c, off);
      off += c.length;
    }
    chunks = [];
    levelCbs.forEach((cb) => cb(0));
    return all;
  }

  return {
    maxDurationMs: MAX_RECORDING_MS,

    async warm() {
      // Nothing to pre-open on native; a granted permission makes start() fast already.
    },

    async start() {
      if (recording) return;
      const my = ++token;
      if (!isRecorderSupported()) throw new RecorderException('unsupported');
      try {
        await ensurePermission();
      } catch (e) {
        throw e instanceof RecorderException ? e : new RecorderException('unsupported', e);
      }
      if (my !== token) throw new RecorderException('unsupported', 'cancelled');
      release();
      chunks = [];
      sampleRate = WAV_SAMPLE_RATE;
      try {
        stream = open();
        collecting = true;
        await stream.start();
        if (stream.sampleRate) sampleRate = stream.sampleRate;
      } catch (e) {
        collecting = false;
        release();
        // AudioRecord fails to start when another app holds the mic or there is no input device.
        throw new RecorderException('no_device', e);
      }
      if (my !== token) {
        // cancel() arrived while the permission prompt / stream start was pending.
        collecting = false;
        release();
        throw new RecorderException('unsupported', 'cancelled');
      }
      recording = true;
      stashed = null;
      maxTimer = setTimeout(() => {
        // Capture stops by itself; stop() will still return what was recorded.
        stashed = halt();
        autoStopCbs.forEach((cb) => cb());
      }, MAX_RECORDING_MS);
    },

    async stop() {
      if (!recording && !stashed) throw new RecorderException('unsupported', 'not recording');
      const samples = await (stashed ?? halt());
      stashed = null;
      return wavClip(floatToWav16k(samples, sampleRate));
    },

    cancel() {
      token++;
      stashed = null;
      recording = false;
      collecting = false;
      chunks = [];
      if (maxTimer) clearTimeout(maxTimer);
      maxTimer = null;
      release();
      levelCbs.forEach((cb) => cb(0));
    },

    onLevel(cb) {
      levelCbs.add(cb);
      return () => levelCbs.delete(cb);
    },

    onAutoStop(cb) {
      autoStopCbs.add(cb);
      return () => autoStopCbs.delete(cb);
    },

    dispose() {
      token++;
      recording = false;
      collecting = false;
      chunks = [];
      stashed = null;
      if (maxTimer) clearTimeout(maxTimer);
      maxTimer = null;
      release();
    },
  };
}
