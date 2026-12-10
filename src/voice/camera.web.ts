// Web frame capture for camera + voice: a <video> element or a camera MediaStream -> base64 JPEG,
// long side <= 1280 px, quality ~0.7, and always <= 1.5 MB (re-encoded smaller if needed). No UI:
// the app shows its own camera preview and calls captureFrame(videoEl) when the owner speaks.
//
//   const b64 = await captureFrame(videoRef.current);
//   attachImageToNextVoiceRequest(b64);         // imageAttachment.ts
//   ... invokeVoice(withAttachedImage(body))     // the photo rides along with the next command
import { base64ByteLength, MAX_IMAGE_BYTES } from '@shared/contracts/voice.ts';

import { CAPTURE_MAX_SIDE, CAPTURE_QUALITY, encodeSteps, fitWithin, type CaptureOptions } from './cameraShared.ts';
import { bytesToBase64 } from './wav.ts';

export { CAPTURE_MAX_SIDE, CAPTURE_QUALITY, fitWithin, type CaptureOptions };

async function videoFrom(source: HTMLVideoElement | MediaStream): Promise<{ video: HTMLVideoElement; cleanup: () => void }> {
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) return { video: source, cleanup: () => {} };
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = source as MediaStream;
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('camera frame timeout')), 3000);
    video.onloadeddata = () => {
      clearTimeout(t);
      resolve();
    };
    void video.play().catch(() => {});
  });
  return {
    video,
    cleanup: () => {
      video.pause();
      video.srcObject = null;
    },
  };
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('JPEG encode failed'))), 'image/jpeg', quality));
}

/** Grabs the current frame as a base64 JPEG (no data: prefix), <= maxSide px and <= 1.5 MB. */
export async function captureFrame(source: HTMLVideoElement | MediaStream, opts: CaptureOptions = {}): Promise<string> {
  const { video, cleanup } = await videoFrom(source);
  try {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) throw new Error('camera has no frame yet');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d not available');
    for (const step of encodeSteps(opts.quality ?? CAPTURE_QUALITY, opts.maxSide ?? CAPTURE_MAX_SIDE)) {
      const { width, height } = fitWithin(vw, vh, step.maxSide);
      canvas.width = width;
      canvas.height = height;
      ctx.drawImage(video, 0, 0, width, height);
      const blob = await toJpeg(canvas, step.quality);
      const b64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      if (base64ByteLength(b64) <= MAX_IMAGE_BYTES) return b64;
    }
    throw new Error('frame too large even at low quality');
  } finally {
    cleanup();
  }
}
