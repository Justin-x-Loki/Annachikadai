// Browser recorder: getUserMedia -> AudioWorklet -> 16 kHz mono 16-bit WAV.
//
// Mic policy (so start() is < 100 ms after the first permission grant, but the browser's
// recording indicator does not stay on forever):
//   - The first start() opens the mic + AudioContext + worklet (permission prompt happens here).
//   - After stop()/cancel() the stream is kept "warm" for WARM_IDLE_MS (20 s). A new start() in
//     that window only flips a flag in the worklet (a few ms).
//   - After WARM_IDLE_MS of no recording, all tracks are stopped and the context is closed, so the
//     indicator turns off. The next start() re-opens (no prompt: permission is remembered).
//   - dispose() releases immediately.
// Samples are only collected while recording; the warm stream is otherwise discarded.
import { floatToWav16k, rms } from './wav.ts';
import { NotImplemented, RecorderException, type WebRecorder } from './recorderShared.ts';
import { MAX_RECORDING_MS } from './types.ts';

export const WARM_IDLE_MS = 20_000;

export { NotImplemented, RecorderException };
export type { WebRecorder };

const WORKLET_SOURCE = `
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.buf = new Float32Array(1024);
    this.n = 0;
    this.port.onmessage = (e) => {
      if (e.data === 'start') { this.recording = true; this.n = 0; }
      else if (e.data === 'stop') {
        this.recording = false;
        if (this.n > 0) { const out = this.buf.slice(0, this.n); this.n = 0; this.port.postMessage(out, [out.buffer]); }
        this.port.postMessage('done');
      }
    };
  }
  process(inputs) {
    if (!this.recording) return true;
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) {
        const out = this.buf.slice(0);
        this.n = 0;
        this.port.postMessage(out, [out.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('annachikadai-capture', CaptureProcessor);
`;

interface Graph {
  stream: MediaStream;
  ctx: AudioContext;
  node: AudioWorkletNode;
  sink: GainNode;
  workletUrl: string;
}

function mapError(e: unknown): RecorderException {
  if (e instanceof RecorderException) return e;
  const name = (e as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return new RecorderException('permission_denied', e);
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return new RecorderException('no_device', e);
  }
  return new RecorderException('unsupported', e);
}

export function isRecorderSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof AudioContext !== 'undefined' &&
    typeof AudioWorkletNode !== 'undefined'
  );
}

/** A recorder that can open the mic ahead of the first hold (only if permission is already granted). */
export interface WarmRecorder extends WebRecorder {
  warm(): Promise<void>;
}

async function micPermissionGranted(): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
    return status?.state === 'granted';
  } catch {
    return false;
  }
}

export function createRecorder(): WarmRecorder {
  let graph: Graph | null = null;
  let opening: Promise<Graph> | null = null;
  let recording = false;
  let chunks: Float32Array[] = [];
  let sampleRate = 48_000;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let finish: (() => void) | null = null;
  let stashed: Promise<Float32Array> | null = null; // samples captured by the 15 s auto-stop
  let token = 0; // bumped by cancel() so an in-flight start() aborts
  const levelCbs = new Set<(l: number) => void>();
  const autoStopCbs = new Set<() => void>();

  const clearTimers = () => {
    if (maxTimer) clearTimeout(maxTimer);
    if (idleTimer) clearTimeout(idleTimer);
    maxTimer = idleTimer = null;
  };

  function release() {
    const g = graph;
    graph = null;
    if (!g) return;
    try {
      g.node.port.onmessage = null;
      g.node.disconnect();
      g.sink.disconnect();
    } catch {
      /* already disconnected */
    }
    g.stream.getTracks().forEach((t) => t.stop());
    void g.ctx.close().catch(() => {});
    URL.revokeObjectURL(g.workletUrl);
  }

  function scheduleIdleRelease() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!recording) release();
    }, WARM_IDLE_MS);
  }

  async function open(): Promise<Graph> {
    if (!isRecorderSupported()) throw new RecorderException('unsupported');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    let ctx: AudioContext | null = null;
    let workletUrl = '';
    try {
      ctx = new AudioContext({ latencyHint: 'interactive' });
      workletUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(workletUrl);
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'annachikadai-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      // A silent sink keeps the node in the render graph in every browser.
      const sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(node);
      node.connect(sink);
      sink.connect(ctx.destination);
      node.port.onmessage = (e: MessageEvent) => {
        const d = e.data;
        if (d === 'done') {
          finish?.();
          return;
        }
        if (!(d instanceof Float32Array)) return;
        if (recording) chunks.push(d);
        const level = Math.min(1, rms(d) * 4);
        levelCbs.forEach((cb) => cb(level));
      };
      sampleRate = ctx.sampleRate;
      return { stream, ctx, node, sink, workletUrl };
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      if (ctx) void ctx.close().catch(() => {});
      if (workletUrl) URL.revokeObjectURL(workletUrl);
      throw e;
    }
  }

  async function ensureGraph(): Promise<Graph> {
    if (graph && graph.ctx.state !== 'closed' && graph.stream.getTracks().every((t) => t.readyState === 'live')) {
      return graph;
    }
    release();
    opening ??= open().finally(() => {
      opening = null;
    });
    graph = await opening;
    return graph;
  }

  /** Stop capture and flush the worklet's tail; returns the collected samples. */
  async function halt(): Promise<Float32Array> {
    if (maxTimer) clearTimeout(maxTimer);
    maxTimer = null;
    const g = graph;
    if (g && recording) {
      const done = new Promise<void>((resolve) => {
        finish = resolve;
        setTimeout(resolve, 250); // never hang if the worklet is gone
      });
      g.node.port.postMessage('stop');
      await done;
      finish = null;
    }
    recording = false;
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const all = new Float32Array(total);
    let off = 0;
    for (const c of chunks) {
      all.set(c, off);
      off += c.length;
    }
    chunks = [];
    levelCbs.forEach((cb) => cb(0));
    scheduleIdleRelease();
    return all;
  }

  return {
    maxDurationMs: MAX_RECORDING_MS,

    async warm() {
      if (recording || !isRecorderSupported() || !(await micPermissionGranted())) return;
      try {
        await ensureGraph();
        if (!recording) scheduleIdleRelease();
      } catch {
        /* pre-warm is best effort; start() reports real errors */
      }
    },

    async start() {
      if (recording) return;
      const my = ++token;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      let g: Graph;
      try {
        g = await ensureGraph();
        if (g.ctx.state === 'suspended') await g.ctx.resume();
      } catch (e) {
        throw mapError(e);
      }
      if (my !== token) {
        // cancel() arrived while the permission prompt / setup was pending.
        scheduleIdleRelease();
        throw new RecorderException('unsupported', 'cancelled');
      }
      chunks = [];
      recording = true;
      g.node.port.postMessage('start');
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
      const wav = floatToWav16k(samples, sampleRate);
      return new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' });
    },

    cancel() {
      token++;
      stashed = null;
      if (recording) {
        recording = false;
        graph?.node.port.postMessage('stop');
      }
      chunks = [];
      if (maxTimer) clearTimeout(maxTimer);
      maxTimer = null;
      levelCbs.forEach((cb) => cb(0));
      scheduleIdleRelease();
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
      chunks = [];
      clearTimers();
      release();
    },
  };
}
