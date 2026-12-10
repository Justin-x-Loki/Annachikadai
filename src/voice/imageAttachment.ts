// Round 4 camera + voice: hold one photo for the NEXT voice request ("idha add panniko").
// Platform-neutral. The app calls withAttachedImage(body) when it builds the request to the `voice`
// function; the photo is used once and expires after 60 s, so an old photo never rides along with a
// later, unrelated command.
import { base64ByteLength, MAX_IMAGE_BYTES, stripDataUrl } from '@shared/contracts/voice.ts';

export const IMAGE_ATTACHMENT_TTL_MS = 60_000;

let pending: { base64: string; expires: number } | null = null;

export class ImageAttachmentError extends Error {
  constructor(readonly code: 'too_large' | 'not_jpeg') {
    super(code === 'too_large' ? 'Photo is larger than 1.5 MB' : 'Photo must be a JPEG');
    this.name = 'ImageAttachmentError';
  }
}

/** Attach a base64 JPEG (captureFrame's output, with or without a data: prefix) to the next voice request. */
export function attachImageToNextVoiceRequest(base64: string, ttlMs: number = IMAGE_ATTACHMENT_TTL_MS): void {
  const b64 = stripDataUrl(base64);
  if (!b64.startsWith('/9j/')) throw new ImageAttachmentError('not_jpeg');
  if (base64ByteLength(b64) > MAX_IMAGE_BYTES) throw new ImageAttachmentError('too_large');
  pending = { base64: b64, expires: Date.now() + ttlMs };
}

/** True while a fresh photo is waiting (e.g. to show a thumbnail / "photo attached"). */
export function hasAttachedImage(): boolean {
  if (pending && Date.now() > pending.expires) pending = null;
  return pending !== null;
}

export function clearAttachedImage(): void {
  pending = null;
}

/** Removes and returns the waiting photo as request fields, or null. */
export function takeAttachedImage(): { image_base64: string; image_mime: 'image/jpeg' } | null {
  if (!hasAttachedImage() || !pending) return null;
  const out = { image_base64: pending.base64, image_mime: 'image/jpeg' as const };
  pending = null;
  return out;
}

/** `{ ...body, image_base64, image_mime }` when a photo is waiting (and consumes it); else `body` unchanged. */
export function withAttachedImage<T extends object>(body: T): T & { image_base64?: string; image_mime?: 'image/jpeg' } {
  const img = takeAttachedImage();
  return img ? { ...body, ...img } : body;
}
