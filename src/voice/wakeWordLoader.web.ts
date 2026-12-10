// Web: Porcupine Web wake word adapter, loaded only when it is configured.
//   1. EXPO_PUBLIC_PICOVOICE_ACCESS_KEY is set (inlined at build time);
//   2. public/wake/hey-annachi.ppn (Web/WASM keyword) and public/wake/porcupine_params.pv are served;
//   3. @picovoice/porcupine-web and @picovoice/web-voice-processor are installed.
// Any missing piece -> { engine: null } and one console message; the listening session then works
// without a wake word. The packages are imported inside try/catch, so Metro treats them as optional
// dependencies and the app bundles and runs without them. Detection runs fully on the device.
import { picovoiceAccessKey, WAKE_KEYWORD_PATH, WAKE_LABEL, WAKE_MODEL_PATH, type WakeWordEngine } from './wakeWord.ts';

export type WakeWordStatus = 'not_configured' | 'missing_files' | 'missing_package' | 'failed' | 'ready';

async function served(path: string): Promise<boolean> {
  try {
    const res = await fetch(path, { method: 'HEAD', cache: 'no-store' });
    // A single-page host answers unknown paths with index.html: that is not a keyword file.
    const type = res.headers.get('content-type') ?? '';
    return res.ok && !type.includes('text/html');
  } catch {
    return false;
  }
}

interface PorcupineModules {
  PorcupineWorker: {
    create(
      accessKey: string,
      keywords: { publicPath: string; label: string }[],
      onDetect: (d: { label: string }) => void,
      model: { publicPath: string },
      options?: { processErrorCallback?: (e: unknown) => void },
    ): Promise<{ release(): Promise<void>; terminate(): void | Promise<void> }>;
  };
  WebVoiceProcessor: { subscribe(h: unknown): Promise<void>; unsubscribe(h: unknown): Promise<void> };
}

async function importPorcupine(): Promise<PorcupineModules | null> {
  try {
    const [pv, wvp] = await Promise.all([
      // Optional packages (not in package.json): Metro bundles them only if installed.
      // eslint-disable-next-line import/no-unresolved
      import('@picovoice/porcupine-web'),
      // eslint-disable-next-line import/no-unresolved
      import('@picovoice/web-voice-processor'),
    ]);
    const mods = { PorcupineWorker: pv.PorcupineWorker, WebVoiceProcessor: wvp.WebVoiceProcessor } as PorcupineModules;
    return mods.PorcupineWorker && mods.WebVoiceProcessor ? mods : null;
  } catch {
    return null;
  }
}

export async function loadWakeWordEngine(): Promise<{ engine: WakeWordEngine | null; status: WakeWordStatus }> {
  const accessKey = picovoiceAccessKey();
  if (!accessKey) return { engine: null, status: 'not_configured' };
  if (!(await served(WAKE_KEYWORD_PATH)) || !(await served(WAKE_MODEL_PATH))) {
    console.info(`[hands-free] Wake word off: ${WAKE_KEYWORD_PATH} or ${WAKE_MODEL_PATH} is not served. See docs/hands-free.md.`);
    return { engine: null, status: 'missing_files' };
  }
  const mods = await importPorcupine();
  if (!mods) {
    console.info(
      '[hands-free] Wake word off: @picovoice/porcupine-web is not installed. Run `npx expo install @picovoice/porcupine-web @picovoice/web-voice-processor` (docs/hands-free.md).',
    );
    return { engine: null, status: 'missing_package' };
  }

  const listeners = new Set<() => void>();
  let handle: Awaited<ReturnType<PorcupineModules['PorcupineWorker']['create']>> | null = null;
  let running = false;

  const engine: WakeWordEngine = {
    name: 'porcupine',
    active: true,
    async start() {
      if (running) return;
      handle ??= await mods.PorcupineWorker.create(
        accessKey,
        [{ publicPath: WAKE_KEYWORD_PATH, label: WAKE_LABEL }],
        () => listeners.forEach((cb) => cb()),
        { publicPath: WAKE_MODEL_PATH },
        { processErrorCallback: (e) => console.warn('[hands-free] wake word error', e) },
      );
      await mods.WebVoiceProcessor.subscribe(handle);
      running = true;
    },
    async stop() {
      if (!running || !handle) return;
      running = false;
      await mods.WebVoiceProcessor.unsubscribe(handle);
    },
    onWake(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    async release() {
      await engine.stop();
      if (handle) {
        await handle.release();
        await handle.terminate();
      }
      handle = null;
    },
  };
  return { engine, status: 'ready' };
}
