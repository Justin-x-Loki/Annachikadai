// Native stub: Android is post-MVP. Same exports as recorder.web.ts.
import { NotImplemented, RecorderException, type WebRecorder } from './recorderShared.ts';

export { NotImplemented, RecorderException };
export type { WebRecorder };

export const WARM_IDLE_MS = 20_000;

export function isRecorderSupported(): boolean {
  return false;
}

export interface WarmRecorder extends WebRecorder {
  warm(): Promise<void>;
}

export function createRecorder(): WarmRecorder {
  throw new NotImplemented('Recorder');
}
