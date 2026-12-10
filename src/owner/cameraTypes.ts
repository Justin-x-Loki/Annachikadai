// CameraSheet contract (round 4). The sheet shows a live rear-camera preview with the talk control
// on top; the voice track's integration step grabs a still with getFrame() when the owner speaks
// and sends it with the audio. The server call is not part of the sheet.
import type { ReactNode, Ref } from 'react';

export interface CameraSheetHandle {
  /** The current frame as a base64 JPEG (no `data:` prefix), longest side at most 1024 px.
   *  Rejects when the camera is not live. */
  getFrame(): Promise<string>;
  /** True while the preview is running. */
  isLive(): boolean;
  /** The barcode currently in view (accepted and seen within the last few seconds), canonical
   *  digits; null when none, or when the sheet does not scan (no onBarcode). */
  getBarcode(): string | null;
}

export type CameraProblem = 'insecure' | 'unsupported' | 'denied' | 'no_camera' | 'failed';

export interface CameraSheetProps {
  visible: boolean;
  onClose(): void;
  /** Talk control released. Default: the owner voice loop (`useOwnerVoice.sendAudio`). The
   *  integration step passes its own handler and calls `ref.current.getFrame()` inside it. */
  onAudio?(wav: Blob): void | Promise<void>;
  /** Talk control busy state. Default: the owner voice loop's `busy`. */
  busy?: boolean;
  /** Shown above the talk control, over the preview (e.g. a ProductConfirmCard). */
  children?: ReactNode;
  /** Replaces the default hint line. */
  hint?: string;
  /** Talk control went down (default: silence the owner voice loop). */
  onTalkStart?(): void;
  /** Given: barcodes are detected while the preview is live (~5 fps; EAN / UPC only) and this is
   *  called with each newly accepted code, and with null once it has gone out of view. */
  onBarcode?(gtin: string | null): void;
  ref?: Ref<CameraSheetHandle>;
}

/** Why the camera cannot start here, or null when it can try. Pure, for tests. */
export function cameraProblem(env: {
  isSecureContext?: boolean;
  hostname?: string;
  hasGetUserMedia: boolean;
}): CameraProblem | null {
  const local = env.hostname === 'localhost' || env.hostname === '127.0.0.1' || env.hostname === '[::1]';
  if (env.isSecureContext === false && !local) return 'insecure';
  if (!env.hasGetUserMedia) return 'unsupported';
  return null;
}

/** getUserMedia error -> problem. */
export function cameraErrorProblem(e: unknown): CameraProblem {
  const name = (e as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'no_camera';
  return 'failed';
}

/** Scale (w, h) so the longest side is at most `max`. */
export function fitWithin(w: number, h: number, max = 1024): { w: number; h: number } {
  const s = Math.min(1, max / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}
