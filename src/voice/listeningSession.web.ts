// Web hands-free listening: getUserMedia -> AudioWorklet (20 ms frames + rms / zero-crossing
// features computed on the audio thread) -> VAD state machine (vad.ts) -> WAV (wav.ts) -> onUtterance.
// Falls back to a ScriptProcessorNode where AudioWorklet is missing. No model, no CDN: the whole
// VAD is ~200 lines of TypeScript bundled with the app.
import { createListeningCore, type FrameSource, type ListeningDeps, type ListeningOptions, type ListeningSession } from './listeningCore.ts';
import { RecorderException } from './recorderShared.ts';
import { createFramer, frameFeatures, type FrameFeatures } from './vad.ts';
import { floatToWav16k } from './wav.ts';
import type { WakeWordEngine } from './wakeWord.ts';

export type { ListeningSession, ListeningOptions };

const FRAME_MS = 20;

const WORKLET_SOURCE = `
class VadFrameProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.len = (options && options.processorOptions && options.processorOptions.frameLen) || 960;
    this.buf = new Float32Array(this.len);
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.len) {
        const f = this.buf;
        let sum = 0, zc = 0, prev = f[0];
        for (let j = 0; j < f.length; j++) {
          const s = f[j];
          sum += s * s;
          if ((s >= 0) !== (prev >= 0)) zc++;
          prev = s;
        }
        this.port.postMessage({ f, r: Math.sqrt(sum / f.length), z: zc / f.length }, [f.buffer]);
        this.buf = new Float32Array(this.len);
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('annachikadai-vad', VadFrameProcessor);
`;

export function isListeningSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof AudioContext !== 'undefined'
  );
}

function mapError(e: unknown): RecorderException {
  if (e instanceof RecorderException) return e;
  const name = (e as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return new RecorderException('permission_denied', e);
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return new RecorderException('no_device', e);
  return new RecorderException('unsupported', e);
}

/** The microphone as a FrameSource. Opening it is the only moment the browser may prompt. */
export function createMicFrameSource(): FrameSource {
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let nodes: AudioNode[] = [];
  let url = '';

  const release = (): void => {
    nodes.forEach((n) => {
      try {
        n.disconnect();
      } catch {
        /* already disconnected */
      }
    });
    nodes = [];
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    if (ctx) void ctx.close().catch(() => {});
    ctx = null;
    if (url) URL.revokeObjectURL(url);
    url = '';
  };

  return {
    async start(onFrame) {
      if (!isListeningSupported()) throw new RecorderException('unsupported');
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        ctx = new AudioContext({ latencyHint: 'interactive' });
        if (ctx.state === 'suspended') await ctx.resume();
        const rate = ctx.sampleRate;
        const frameLen = Math.round((rate * FRAME_MS) / 1000);
        const source = ctx.createMediaStreamSource(stream);
        const sink = ctx.createGain();
        sink.gain.value = 0; // keeps the node pulled by the graph; nothing is played
        sink.connect(ctx.destination);
        if (typeof AudioWorkletNode !== 'undefined' && ctx.audioWorklet) {
          url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
          await ctx.audioWorklet.addModule(url);
          const node = new AudioWorkletNode(ctx, 'annachikadai-vad', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: 1,
            channelCountMode: 'explicit',
            processorOptions: { frameLen },
          });
          node.port.onmessage = (e: MessageEvent<{ f: Float32Array; r: number; z: number }>) => {
            const features: FrameFeatures = { rms: e.data.r, zcr: e.data.z };
            onFrame(e.data.f, rate, features);
          };
          source.connect(node);
          node.connect(sink);
          nodes = [source, node, sink];
        } else {
          // Fallback: ScriptProcessorNode (deprecated, still in every browser).
          const proc = ctx.createScriptProcessor(1024, 1, 1);
          const framer = createFramer(frameLen, (f) => onFrame(f, rate, frameFeatures(f)));
          proc.onaudioprocess = (e) => framer(new Float32Array(e.inputBuffer.getChannelData(0)));
          source.connect(proc);
          proc.connect(sink);
          nodes = [source, proc, sink];
        }
      } catch (e) {
        release();
        throw mapError(e);
      }
    },
    stop: release,
  };
}

export function encodeWavBlob(samples: Float32Array, sampleRate: number): Blob {
  const wav = floatToWav16k(samples, sampleRate);
  return new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' });
}

/** A hands-free session on the real microphone. `wake`: an engine from loadWakeWordEngine(), or null. */
export function createListeningSession(
  opts: ListeningOptions,
  extra: { wake?: WakeWordEngine | null; source?: FrameSource } = {},
): ListeningSession {
  const deps: ListeningDeps = { source: extra.source ?? createMicFrameSource(), encode: encodeWavBlob, wake: extra.wake ?? null };
  return createListeningCore(opts, deps);
}
