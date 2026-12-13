// CameraSheet contract (round 4). The sheet shows a live rear-camera preview with the talk control
// on top; the voice track's integration step grabs a still with getFrame() when the owner speaks
// and sends it with the audio. The server call is not part of the sheet.
import type { ReactNode, Ref } from 'react';

import type { MsgKey } from '@/lib/i18n.ts';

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
  /** Given: barcodes are detected while the preview is live (adaptive rate; EAN / UPC only) and this
   *  is called with each newly accepted code, and with null once it has gone out of view. The sheet
   *  then also shows the guide box, "Type barcode" and "Capture photo" (scan-fix). */
  onBarcode?(gtin: string | null): void;
  /** Scan UX: a short purpose line above the title ("Receive stock"), so the sheet says what it is
   *  for when opened from the bill page. */
  purpose?: string;
  /** Hide the barcode tools (Type barcode / Capture photo / light) while a confirm card is shown,
   *  so the card and the talk button fit on a phone. */
  hideTools?: boolean;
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

const PROBLEM_TEXT: Record<CameraProblem, MsgKey> = {
  insecure: 'scan.insecure',
  unsupported: 'scan.unsupported',
  denied: 'scan.denied',
  no_camera: 'scan.noCamera',
  failed: 'scan.failed',
};

/** How long "Starting camera…" may stand alone: after this the permission prompt is likely unanswered. */
export const CAMERA_WAIT_MS = 4000;

/**
 * The line in the middle of the sheet while there is no picture; null once the camera is live.
 * Denied at once, or no stream after CAMERA_WAIT_MS (an unanswered permission prompt gives no event):
 * allow the camera, or type the barcode.
 */
export function cameraStatus(s: { problem: CameraProblem | null; live: boolean; waited: boolean; scanning: boolean }): MsgKey | null {
  if (s.problem) return s.problem === 'denied' && s.scanning ? 'scan.allowOrType' : PROBLEM_TEXT[s.problem];
  if (s.live) return null;
  return s.waited && s.scanning ? 'scan.allowOrType' : 'scan.starting';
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

// ---- scan-fix: camera constraints (pure, unit-tested) ---------------------------------------

/** getUserMedia video constraints. `strict`: ask for at least 1280x720 (a sharper barcode); the
 *  sheet retries without the minimum when a camera cannot do it (OverconstrainedError). */
export function videoConstraints(strict: boolean): MediaTrackConstraints {
  return {
    facingMode: { ideal: 'environment' },
    width: strict ? { ideal: 1920, min: 1280 } : { ideal: 1920 },
    height: strict ? { ideal: 1080, min: 720 } : { ideal: 1080 },
    frameRate: { ideal: 30 },
  };
}

/** What a camera track may support beyond the standard typings (Chrome: focusMode, torch, zoom). */
export interface ExtraCapabilities {
  focusMode?: string[];
  torch?: boolean;
}

/** The `advanced` constraints worth applying for barcodes: continuous autofocus when offered. */
export function focusConstraints(caps: ExtraCapabilities | null | undefined): MediaTrackConstraints | null {
  if (caps?.focusMode?.includes('continuous')) return { advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] };
  return null;
}

export function supportsTorch(caps: ExtraCapabilities | null | undefined): boolean {
  return caps?.torch === true;
}

export function torchConstraints(on: boolean): MediaTrackConstraints {
  return { advanced: [{ torch: on } as MediaTrackConstraintSet] };
}

/** "Type barcode": the digits typed (spaces / dashes ignored) -> canonical code, or null when not a
 *  valid EAN-13 / EAN-8 / UPC-A / GTIN-14 (check digit included). */
export function typedGtin(text: string, normalize: (raw: string) => string | null): string | null {
  const digits = text.replace(/[\s-]+/g, '');
  if (!/^\d{8,14}$/.test(digits)) return null;
  return normalize(digits);
}
