import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createListeningCore, type FrameSource, type ListeningOptions } from '../listeningCore';
import type { ListeningState } from '../types';
import { createNoopWakeWord, type WakeWordEngine } from '../wakeWord';
import { resetVoiceActivity, setManualCapture, ttsStarted } from '../voiceActivity';

const RATE = 16_000;
const FRAME = 320;

function speechFrame(k: number): Float32Array {
  return Float32Array.from({ length: FRAME }, (_, i) => {
    const t = (k * FRAME + i) / RATE;
    return Math.sin(2 * Math.PI * 180 * t) * (0.05 + 0.25 * Math.abs(Math.sin(2 * Math.PI * 4 * t)));
  });
}
const silentFrame = (): Float32Array => new Float32Array(FRAME);

class FakeSource implements FrameSource {
  cb: ((f: Float32Array, r: number) => void) | null = null;
  starts = 0;
  stops = 0;
  fail: unknown = null;
  k = 0;
  async start(cb: (f: Float32Array, r: number) => void) {
    this.starts++;
    if (this.fail) throw this.fail;
    this.cb = cb;
  }
  stop() {
    this.stops++;
    this.cb = null;
  }
  get open() {
    return this.cb !== null;
  }
  /** Feed `ms` of audio; advances fake time in step so timers fire in order. */
  feed(kind: 'speech' | 'silence', ms: number) {
    for (let i = 0; i < ms / 20; i++) {
      this.cb?.(kind === 'speech' ? speechFrame(this.k) : silentFrame(), RATE);
      this.k++;
      vi.advanceTimersByTime(20);
    }
  }
}

class FakeWake implements WakeWordEngine {
  name = 'fake';
  active = true;
  started = 0;
  stopped = 0;
  cbs = new Set<() => void>();
  async start() {
    this.started++;
  }
  async stop() {
    this.stopped++;
  }
  onWake(cb: () => void) {
    this.cbs.add(cb);
    return () => this.cbs.delete(cb);
  }
  fire() {
    this.cbs.forEach((c) => c());
  }
}

function setup(over: Partial<ListeningOptions> = {}, wake: WakeWordEngine | null = null) {
  const src = new FakeSource();
  const states: ListeningState[] = [];
  const sent: Blob[] = [];
  const session = createListeningCore(
    {
      onUtterance: (wav) => {
        sent.push(wav);
      },
      onState: (s) => states.push(s),
      ...over,
    },
    { source: src, encode: (s) => new Blob([new Uint8Array(s.length)]), wake },
  );
  return { src, states, sent, session };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  resetVoiceActivity();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('listening session', () => {
  it('tap once, then each spoken utterance is sent; silence sends nothing', async () => {
    const { src, states, sent, session } = setup();
    await session.start();
    expect(session.state).toBe('listening');
    src.feed('silence', 3000);
    expect(sent).toHaveLength(0);
    src.feed('speech', 1000);
    expect(session.state).toBe('hearing');
    src.feed('silence', 800);
    await flush();
    expect(sent).toHaveLength(1);
    expect(session.state).toBe('listening');
    src.feed('speech', 800);
    src.feed('silence', 800);
    await flush();
    expect(sent).toHaveLength(2);
    expect(states).toEqual(['listening', 'hearing', 'sending', 'listening', 'hearing', 'sending', 'listening']);
  });

  it('shows sending until onUtterance resolves and drops audio meanwhile', async () => {
    let resolve!: () => void;
    const calls: Blob[] = [];
    const { src, session } = setup({
      onUtterance: (w) => {
        calls.push(w);
        return new Promise<void>((r) => (resolve = r));
      },
    });
    await session.start();
    src.feed('speech', 800);
    src.feed('silence', 800);
    expect(session.state).toBe('sending');
    src.feed('speech', 1000);
    src.feed('silence', 800);
    expect(calls).toHaveLength(1);
    resolve();
    await flush();
    expect(session.state).toBe('listening');
  });

  it('never captures the app speaking: paused during TTS and for 300 ms after', async () => {
    const { src, sent, session } = setup();
    await session.start();
    const end = ttsStarted();
    expect(session.state).toBe('speaking');
    src.feed('speech', 2000); // the app's own voice leaking into the mic
    src.feed('silence', 800);
    end();
    src.feed('speech', 200); // echo tail within 300 ms
    src.feed('silence', 900);
    await flush();
    expect(sent).toHaveLength(0);
    expect(session.state).toBe('listening');
    src.feed('speech', 800);
    src.feed('silence', 800);
    await flush();
    expect(sent).toHaveLength(1);
  });

  it('TTS starting mid-utterance drops that utterance', async () => {
    const { src, sent, session } = setup();
    await session.start();
    src.feed('speech', 600);
    expect(session.state).toBe('hearing');
    const end = ttsStarted();
    src.feed('speech', 600);
    end();
    src.feed('silence', 1200);
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('pauses while the talk button is held (no double send)', async () => {
    const { src, sent, session } = setup();
    await session.start();
    setManualCapture(true);
    src.feed('speech', 1500);
    setManualCapture(false);
    src.feed('silence', 1200);
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('auto-sleeps after 25 s without an utterance and releases the mic; toggle resumes', async () => {
    const { src, session } = setup();
    await session.start();
    src.feed('silence', 24_000);
    expect(session.state).toBe('listening');
    src.feed('silence', 1200);
    expect(session.state).toBe('asleep');
    expect(src.open).toBe(false);
    await session.toggle();
    expect(session.state).toBe('listening');
    expect(src.open).toBe(true);
  });

  it('an utterance resets the sleep timer', async () => {
    const { src, session } = setup();
    await session.start();
    src.feed('silence', 20_000);
    src.feed('speech', 800);
    src.feed('silence', 800);
    await flush();
    src.feed('silence', 20_000);
    expect(session.state).toBe('listening');
  });

  it('explicit stop releases everything; late results are ignored', async () => {
    let resolve!: () => void;
    const { src, session, states } = setup({ onUtterance: () => new Promise<void>((r) => (resolve = r)) });
    await session.start();
    src.feed('speech', 800);
    src.feed('silence', 800);
    session.stop();
    expect(session.state).toBe('off');
    expect(src.stops).toBeGreaterThan(0);
    resolve();
    await flush();
    expect(session.state).toBe('off');
    expect(states[states.length - 1]).toBe('off');
  });

  it('mic errors are reported and the session stays off', async () => {
    const errors: string[] = [];
    const { src, session } = setup({ onError: (c) => errors.push(c) });
    src.fail = Object.assign(new Error('denied'), { code: 'permission_denied' });
    await session.start();
    expect(session.state).toBe('off');
    expect(errors).toEqual(['permission_denied']);
  });

  it('the no-op wake word engine means direct listening', async () => {
    const { session } = setup({}, createNoopWakeWord());
    await session.start();
    expect(session.state).toBe('listening');
  });
});

describe('wake word mode', () => {
  it('stays armed with the mic closed until the wake word; then one utterance + 8 s follow-up', async () => {
    const wake = new FakeWake();
    const { src, sent, session } = setup({}, wake);
    await session.start();
    expect(session.state).toBe('armed');
    expect(src.open).toBe(false);
    expect(wake.started).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(session.state).toBe('armed'); // never sleeps while armed
    wake.fire();
    await flush();
    expect(session.state).toBe('listening');
    expect(src.open).toBe(true);
    src.feed('speech', 800);
    src.feed('silence', 800);
    await flush();
    expect(sent).toHaveLength(1);
    // follow-up: another command within 8 s needs no wake word
    src.feed('silence', 5000);
    src.feed('speech', 800);
    src.feed('silence', 800);
    await flush();
    expect(sent).toHaveLength(2);
    src.feed('silence', 8200);
    expect(session.state).toBe('armed');
    expect(src.open).toBe(false);
  });

  it('no speech within 8 s of the wake word goes back to armed', async () => {
    const wake = new FakeWake();
    const { src, session } = setup({}, wake);
    await session.start();
    wake.fire();
    await flush();
    src.feed('silence', 8200);
    expect(session.state).toBe('armed');
  });

  it('stop stops the engine', async () => {
    const wake = new FakeWake();
    const { session } = setup({}, wake);
    await session.start();
    session.stop();
    await flush();
    expect(wake.stopped).toBe(1);
    expect(session.state).toBe('off');
  });
});

// Review round 4: one FrameSource holds one stream, so two overlapping start() calls leaked the
// first microphone stream (never released) and fed the VAD duplicated frames.
class SlowSource implements FrameSource {
  pending: (() => void)[] = [];
  live = 0;
  maxLive = 0;
  starts = 0;
  stops = 0;
  start() {
    this.starts++;
    return new Promise<void>((resolve) => {
      this.pending.push(() => {
        this.live++;
        this.maxLive = Math.max(this.maxLive, this.live);
        resolve();
      });
    });
  }
  stop() {
    this.stops++;
    this.live = Math.max(0, this.live - 1);
  }
  grant() {
    this.pending.shift()?.();
  }
}

describe('mic starts never overlap (review round 4)', () => {
  const make = (src: SlowSource, sleepAfterMs = 1000) =>
    createListeningCore({ onUtterance: () => {}, sleepAfterMs }, { source: src, encode: () => new Blob([]) });

  it('a double tap on "asleep" opens the microphone once', async () => {
    const src = new SlowSource();
    const s = make(src);
    const first = s.start();
    src.grant();
    await first;
    vi.advanceTimersByTime(1100);
    expect(s.state).toBe('asleep');
    const a = s.wakeNow();
    const b = s.wakeNow();
    const c = s.start();
    src.grant();
    src.grant();
    await Promise.all([a, b, c]);
    expect(src.starts).toBe(2); // the first run + one wake
    expect(src.live).toBe(1);
    expect(s.state).toBe('listening');
    s.stop();
    expect(src.live).toBe(0);
  });

  it('stop then start while the permission prompt is open: the old stream is released before the new one opens', async () => {
    const src = new SlowSource();
    const s = make(src, 60_000);
    const first = s.start();
    s.stop();
    const second = s.start();
    expect(src.starts).toBe(1); // the second start waits for the first to settle
    src.grant(); // first resolves: stale, released
    await flush();
    expect(src.starts).toBe(2);
    src.grant();
    await Promise.all([first, second]);
    expect(src.maxLive).toBe(1);
    expect(src.live).toBe(1);
    expect(s.state).toBe('listening');
    s.stop();
    expect(src.live).toBe(0);
  });
});
