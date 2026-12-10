import { describe, expect, it } from 'vitest';

import { createFramer, createVad, DEFAULT_VAD_CONFIG, frameFeatures, type VadEvent } from '../vad';

const RATE = 16_000;
const FRAME = 320; // 20 ms

/** Deterministic pseudo-random noise. */
function rng(seed = 1): () => number {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648 - 0.5;
  };
}

type Kind = 'silence' | 'speech' | 'hiss' | 'hum';

/** Builds `ms` of audio, frame by frame. Speech: a 180 Hz voice with a 4 Hz syllable envelope. */
function frames(kind: Kind, ms: number, t0 = { t: 0 }, rand = rng(7)): Float32Array[] {
  const out: Float32Array[] = [];
  for (let k = 0; k < ms / 20; k++) {
    const f = new Float32Array(FRAME);
    for (let i = 0; i < FRAME; i++) {
      const t = t0.t++ / RATE;
      if (kind === 'silence') f[i] = rand() * 0.004;
      else if (kind === 'speech') f[i] = Math.sin(2 * Math.PI * 180 * t) * (0.05 + 0.25 * Math.abs(Math.sin(2 * Math.PI * 4 * t))) + rand() * 0.004;
      else if (kind === 'hiss') f[i] = (i % 2 ? 1 : -1) * 0.012 + rand() * 0.004;
      else f[i] = Math.sin(2 * Math.PI * 120 * t) * 0.08; // steady hum
    }
    out.push(f);
  }
  return out;
}

function run(seq: [Kind, number][], cfg = {}): VadEvent[] {
  const vad = createVad(RATE, cfg);
  const clock = { t: 0 };
  const out: VadEvent[] = [];
  for (const [kind, ms] of seq) for (const f of frames(kind, ms, clock)) out.push(...vad.push(f));
  return out;
}

describe('frameFeatures', () => {
  it('rms and zero-crossing rate', () => {
    expect(frameFeatures(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toEqual({ rms: 0.5, zcr: 0.75 });
    expect(frameFeatures(new Float32Array(0))).toEqual({ rms: 0, zcr: 0 });
  });
});

describe('VAD state machine', () => {
  it('silence alone emits nothing', () => {
    expect(run([['silence', 5000]])).toEqual([]);
  });

  it('one utterance: start, then the utterance after ~700 ms of silence, with ~300 ms pre-roll', () => {
    const ev = run([['silence', 1000], ['speech', 1200], ['silence', 1000]]);
    expect(ev.map((e) => e.type)).toEqual(['start', 'utterance']);
    const u = ev[1] as Extract<VadEvent, { type: 'utterance' }>;
    expect(u.reason).toBe('silence');
    // 300 pre-roll + 1200 speech + <= 200 tail (onset frames are part of the speech)
    expect(u.durationMs).toBeGreaterThanOrEqual(1400);
    expect(u.durationMs).toBeLessThanOrEqual(1760);
    expect(u.speechMs).toBeGreaterThan(1000);
    expect(u.samples.length).toBe(Math.round((u.durationMs / 1000) * RATE));
  });

  it('the utterance ends only after the 700 ms hangover (short pauses stay inside)', () => {
    const ev = run([['silence', 500], ['speech', 600], ['silence', 400], ['speech', 600], ['silence', 1000]]);
    expect(ev.filter((e) => e.type === 'utterance')).toHaveLength(1);
    const ev2 = run([['silence', 500], ['speech', 600], ['silence', 900], ['speech', 600], ['silence', 1000]]);
    expect(ev2.filter((e) => e.type === 'utterance')).toHaveLength(2);
  });

  it('discards blips shorter than 350 ms of speech', () => {
    const ev = run([['silence', 500], ['speech', 200], ['silence', 1000]]);
    expect(ev.map((e) => e.type)).toEqual(['start', 'discard']);
    expect(ev[1]).toEqual({ type: 'discard', reason: 'too_short' });
  });

  it('a click shorter than the onset never even starts', () => {
    expect(run([['silence', 500], ['speech', 40], ['silence', 1000]])).toEqual([]);
  });

  it('caps an utterance at 15 s', () => {
    const ev = run([['silence', 300], ['speech', 16_000]]);
    const u = ev.find((e) => e.type === 'utterance') as Extract<VadEvent, { type: 'utterance' }>;
    expect(u.reason).toBe('max');
    expect(u.durationMs).toBeLessThanOrEqual(DEFAULT_VAD_CONFIG.maxUtteranceMs + 20);
  });

  it('ignores hiss (high zero-crossing rate) slightly above the floor', () => {
    expect(run([['silence', 1000], ['hiss', 2000], ['silence', 1000]]).filter((e) => e.type === 'utterance')).toEqual([]);
  });

  it('steady hum is discarded as stationary and raises the noise floor', () => {
    const vad = createVad(RATE);
    const clock = { t: 0 };
    const ev: VadEvent[] = [];
    for (const f of [...frames('silence', 500, clock), ...frames('hum', 16_000, clock)]) ev.push(...vad.push(f));
    expect(ev.filter((e) => e.type === 'utterance')).toEqual([]);
    expect(ev).toContainEqual({ type: 'discard', reason: 'stationary' });
    expect(vad.noiseFloor).toBeGreaterThan(0.04);
    // After learning the hum, speech on top of it is still heard.
    const more: VadEvent[] = [];
    for (const f of frames('speech', 1200, clock).map((s, k) => s.map((x, i) => x * 2 + Math.sin(2 * Math.PI * 120 * ((k * FRAME + i) / RATE)) * 0.08)))
      more.push(...vad.push(Float32Array.from(f)));
    for (const f of frames('hum', 1000, clock)) more.push(...vad.push(f));
    expect(more.some((e) => e.type === 'utterance')).toBe(true);
  });

  it('suppression drops an utterance in progress and ignores frames until lifted', () => {
    const vad = createVad(RATE);
    const clock = { t: 0 };
    for (const f of frames('silence', 500, clock)) vad.push(f);
    const started = frames('speech', 300, clock).flatMap((f) => vad.push(f));
    expect(started).toEqual([{ type: 'start' }]);
    expect(vad.setSuppressed(true)).toEqual([{ type: 'discard', reason: 'suppressed' }]);
    expect(frames('speech', 2000, clock).flatMap((f) => vad.push(f))).toEqual([]);
    expect(vad.setSuppressed(false)).toEqual([]);
    expect(vad.phase).toBe('silence');
    const after = [...frames('speech', 800, clock), ...frames('silence', 1000, clock)].flatMap((f) => vad.push(f));
    expect(after.map((e) => e.type)).toEqual(['start', 'utterance']);
  });

  it('precomputed features from the worklet give the same result', () => {
    const vad1 = createVad(RATE);
    const vad2 = createVad(RATE);
    const seq = [...frames('silence', 500), ...frames('speech', 900), ...frames('silence', 900)];
    const a = seq.flatMap((f) => vad1.push(f)).map((e) => e.type);
    const b = seq.flatMap((f) => vad2.push(f, frameFeatures(f))).map((e) => e.type);
    expect(a).toEqual(b);
  });

  it('works at 48 kHz frame sizes', () => {
    const vad = createVad(48_000);
    const make = (amp: (t: number) => number, ms: number, off: number): Float32Array[] =>
      Array.from({ length: ms / 20 }, (_, k) => Float32Array.from({ length: 960 }, (_, i) => amp((off + k * 960 + i) / 48_000)));
    const speech = (t: number) => Math.sin(2 * Math.PI * 180 * t) * (0.05 + 0.25 * Math.abs(Math.sin(2 * Math.PI * 4 * t)));
    const ev = [...make(() => 0, 500, 0), ...make(speech, 1000, 24_000), ...make(() => 0, 1000, 72_000)].flatMap((f) => vad.push(f));
    expect(ev.map((e) => e.type)).toEqual(['start', 'utterance']);
  });
});

describe('createFramer', () => {
  it('re-chunks arbitrary buffers into exact frames', () => {
    const got: number[] = [];
    const framer = createFramer(320, (f) => got.push(f.length, f[0] as number));
    const chunk = Float32Array.from({ length: 1024 }, (_, i) => i);
    framer(chunk);
    framer(chunk);
    expect(got).toEqual([320, 0, 320, 320, 320, 640, 320, 960, 320, 256, 320, 576]);
  });
});
