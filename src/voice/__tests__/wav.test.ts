import { describe, expect, it } from 'vitest';

import {
  bufferToMono,
  bytesToBase64,
  encodeWav,
  floatToPcm16,
  floatToWav16k,
  resample,
  rms,
  wavClip,
  wavDurationMs,
} from '../wav.ts';

const ascii = (b: Uint8Array, off: number, len: number) => String.fromCharCode(...b.slice(off, off + len));

describe('encodeWav', () => {
  it('writes a correct 44-byte PCM mono 16 kHz header', () => {
    const wav = encodeWav(new Int16Array([0, 1000, -1000, 32767]));
    const v = new DataView(wav.buffer);
    expect(wav.length).toBe(44 + 8);
    expect(ascii(wav, 0, 4)).toBe('RIFF');
    expect(v.getUint32(4, true)).toBe(36 + 8);
    expect(ascii(wav, 8, 4)).toBe('WAVE');
    expect(ascii(wav, 12, 4)).toBe('fmt ');
    expect(v.getUint32(16, true)).toBe(16);
    expect(v.getUint16(20, true)).toBe(1);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint32(28, true)).toBe(32000);
    expect(v.getUint16(32, true)).toBe(2);
    expect(v.getUint16(34, true)).toBe(16);
    expect(ascii(wav, 36, 4)).toBe('data');
    expect(v.getUint32(40, true)).toBe(8);
    expect(v.getInt16(46, true)).toBe(1000);
    expect(v.getInt16(48, true)).toBe(-1000);
  });
});

describe('resample', () => {
  it('48 kHz to 16 kHz gives 1/3 the length', () => {
    expect(resample(new Float32Array(48000), 48000).length).toBe(16000);
  });
  it('44.1 kHz to 16 kHz gives about 16000 samples per second', () => {
    const out = resample(new Float32Array(44100), 44100);
    expect(Math.abs(out.length - 16000)).toBeLessThanOrEqual(1);
  });
  it('preserves a DC level and passes 16 kHz through', () => {
    const dc = new Float32Array(4800).fill(0.5);
    const out = resample(dc, 48000);
    expect(out.every((s) => Math.abs(s - 0.5) < 1e-6)).toBe(true);
    const same = new Float32Array(10);
    expect(resample(same, 16000)).toBe(same);
  });
  it('upsamples 8 kHz to 16 kHz', () => {
    expect(resample(new Float32Array(800), 8000).length).toBe(1600);
  });
});

describe('floatToPcm16', () => {
  it('clips and scales', () => {
    const pcm = floatToPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
    expect(Array.from(pcm)).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });
});

describe('floatToWav16k / duration', () => {
  it('1 s at 48 kHz becomes a 1 s 16 kHz WAV', () => {
    const wav = floatToWav16k(new Float32Array(48000), 48000);
    expect(wav.length).toBe(44 + 16000 * 2);
    expect(wavDurationMs(wav)).toBe(1000);
  });
});

describe('rms', () => {
  it('is 0 for silence/empty and the amplitude for a constant', () => {
    expect(rms(new Float32Array(0))).toBe(0);
    expect(rms(new Float32Array(10))).toBe(0);
    expect(rms(new Float32Array(10).fill(0.5))).toBeCloseTo(0.5);
  });
});

describe('bytesToBase64', () => {
  it('matches btoa for all padding lengths', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 100, 70000]) {
      const b = new Uint8Array(n).map((_, i) => (i * 37) % 256);
      let bin = '';
      for (const x of b) bin += String.fromCharCode(x);
      expect(bytesToBase64(b)).toBe(btoa(bin));
    }
  });
});

describe('native recorder helpers', () => {
  it('bufferToMono copies mono float32 and ignores a ragged tail', () => {
    const src = new Float32Array([0.1, -0.2, 0.3]);
    const bytes = new Uint8Array(src.byteLength + 2);
    bytes.set(new Uint8Array(src.buffer));
    const out = bufferToMono({ data: bytes.buffer, channels: 1 });
    expect(Array.from(out)).toEqual(Array.from(src));
    bytes.fill(0);
    expect(out[1]).toBeCloseTo(-0.2); // a copy, not a view
  });

  it('bufferToMono averages interleaved stereo', () => {
    const src = new Float32Array([0.5, -0.5, 1, 0]);
    expect(Array.from(bufferToMono({ data: src.buffer, channels: 2 }))).toEqual([0, 0.5]);
  });

  it('wavClip exposes the same size/type/bytes a browser Blob would', async () => {
    const wav = floatToWav16k(new Float32Array(16_000).fill(0.25), 16_000);
    const clip = wavClip(wav.subarray(0));
    expect(clip.size).toBe(44 + 32_000);
    expect(clip.type).toBe('audio/wav');
    const back = new Uint8Array(await clip.arrayBuffer());
    expect(back).toEqual(wav);
    expect(wavDurationMs(back)).toBe(1000);
  });
});
