// Pure helpers for frame capture (shared by camera.web.ts and camera.native.ts, unit-tested).
export const CAPTURE_MAX_SIDE = 1280;
export const CAPTURE_QUALITY = 0.7;

export interface CaptureOptions {
  /** Long side in px after downscale (default 1280). */
  maxSide?: number;
  /** JPEG quality 0..1 (default 0.7). */
  quality?: number;
}

/** Scales (w, h) so the long side is at most maxSide; never upscales. Integer px, at least 1. */
export function fitWithin(width: number, height: number, maxSide: number = CAPTURE_MAX_SIDE): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= maxSide || long === 0) return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  const k = maxSide / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Encoding attempts, best first, until one fits the 1.5 MB cap: quality steps, then a smaller size. */
export function encodeSteps(quality: number, maxSide: number): { quality: number; maxSide: number }[] {
  return [
    { quality, maxSide },
    { quality: Math.min(quality, 0.5), maxSide },
    { quality: Math.min(quality, 0.5), maxSide: Math.round(maxSide * 0.75) },
    { quality: 0.4, maxSide: Math.round(maxSide * 0.5) },
  ];
}
