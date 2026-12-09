// Pure audio helpers (no DOM): resampling, PCM16 conversion, WAV encoding, base64.
// Runs in the browser, Vitest and Node.
import { WAV_SAMPLE_RATE, type WavClip } from './types.ts';

/**
 * Resample mono float samples from `inRate` to `outRate`. Downsampling averages the input
 * samples that fall into each output sample (box filter; adequate anti-aliasing for speech).
 * Returns the input unchanged when the rates match.
 */
export function resample(input: Float32Array, inRate: number, outRate: number = WAV_SAMPLE_RATE): Float32Array {
  if (inRate === outRate) return input;
  if (inRate < outRate) {
    // Upsample (rare: only if the context could not run at >= 16 kHz): linear interpolation.
    const outLen = Math.floor((input.length * outRate) / inRate);
    const out = new Float32Array(outLen);
    const ratio = inRate / outRate;
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(i0 + 1, input.length - 1);
      const f = pos - i0;
      out[i] = input[i0] * (1 - f) + input[i1] * f;
    }
    return out;
  }
  const ratio = inRate / outRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.max(start + 1, Math.floor((i + 1) * ratio)), input.length);
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / (end - start);
  }
  return out;
}

/** Float [-1, 1] to signed 16-bit PCM, clipping out-of-range values. */
export function floatToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

/** 44-byte RIFF/WAVE header + PCM16 mono data, as raw bytes. */
export function encodeWav(pcm: Int16Array, sampleRate: number = WAV_SAMPLE_RATE): Uint8Array {
  const dataBytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const str = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  str(36, 'data');
  v.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i], true);
  return new Uint8Array(buf);
}

/** Convenience: float mono at `inRate` to 16 kHz mono PCM16 WAV bytes. */
export function floatToWav16k(input: Float32Array, inRate: number): Uint8Array {
  return encodeWav(floatToPcm16(resample(input, inRate, WAV_SAMPLE_RATE)), WAV_SAMPLE_RATE);
}

/** RMS of a float buffer, 0..1. */
export function rms(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** Duration in ms of a WAV produced by encodeWav (reads the header). */
export function wavDurationMs(bytes: Uint8Array): number {
  if (bytes.length < 44) return 0;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byteRate = v.getUint32(28, true);
  const dataBytes = v.getUint32(40, true);
  return byteRate ? Math.round((dataBytes / byteRate) * 1000) : 0;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 of raw bytes without btoa/Buffer (works everywhere, no stack overflow on big input). */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const n = bytes.length;
  for (let i = 0; i < n; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < n ? bytes[i + 1] : 0;
    const b2 = i + 2 < n ? bytes[i + 2] : 0;
    out += B64[b0 >> 2] + B64[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < n ? B64[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < n ? B64[b2 & 63] : '=';
  }
  return out;
}

/**
 * Mono float32 copy of one native stream buffer (float32 PCM, interleaved when channels > 1).
 * Always copies: the native side may reuse the memory behind `data` after the event.
 */
export function bufferToMono(buf: { data: ArrayBuffer; channels: number }): Float32Array {
  const all = new Float32Array(buf.data, 0, Math.floor(buf.data.byteLength / 4));
  const ch = Math.max(1, buf.channels | 0);
  if (ch === 1) return all.slice();
  const out = new Float32Array(Math.floor(all.length / ch));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let c = 0; c < ch; c++) s += all[i * ch + c];
    out[i] = s / ch;
  }
  return out;
}

/** WAV bytes -> the object the rest of the app treats like a Blob. */
export function wavClip(bytes: Uint8Array): WavClip {
  return {
    size: bytes.byteLength,
    type: 'audio/wav',
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  };
}
