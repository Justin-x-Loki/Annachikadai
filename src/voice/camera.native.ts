// Native: no frame capture yet (web only for the finale). Same exports as camera.web.ts.
import { NotImplemented } from './recorderShared.ts';
import { CAPTURE_MAX_SIDE, CAPTURE_QUALITY, fitWithin, type CaptureOptions } from './cameraShared.ts';

export { CAPTURE_MAX_SIDE, CAPTURE_QUALITY, fitWithin, type CaptureOptions };

export async function captureFrame(_source: unknown, _opts: CaptureOptions = {}): Promise<string> {
  throw new NotImplemented('captureFrame');
}
