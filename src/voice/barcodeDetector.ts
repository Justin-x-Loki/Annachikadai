// Barcode detection for the live camera preview (web). Native BarcodeDetector when the browser has
// it with the retail formats (Android Chrome, macOS / iOS Safari 17+); otherwise zxing-cpp as
// WebAssembly (zxingWasmDecode.ts), and @zxing/library if the .wasm cannot be loaded. Both
// fallbacks are lazy chunks, loaded on first use. EAN-13, EAN-8, UPC-A and UPC-E only: QR codes
// (UPI stickers, ads) are ignored. Every result is check-digit validated and normalised.
//
// Scan-fix: the fallbacks decode crops of the FULL-resolution video frame (barcodeFrames.ts), not a
// downscaled copy, within a time budget per detection; `detectStill` runs a heavier pass on one
// captured still ("Capture photo").
import { BARCODE_FORMATS, normalizeGtin, type BarcodeFormat } from '@shared/barcode.ts';

import { attemptImage, CAPTURE_BUDGET_MS, DECODE_BUDGET_MS, decodePlan, planRegion, planWithin, rgbaToLuma, runAttempts, type Luma } from './barcodeFrames';

export interface DetectedBarcode {
  format: BarcodeFormat;
  /** Canonical digits (what products.gtin stores). */
  gtin: string;
}

/** What can be decoded: the live <video>, or a captured still (ImageBitmap / canvas). */
export type StillSource = ImageBitmap | HTMLCanvasElement;
export type BarcodeDetect = (video: HTMLVideoElement) => Promise<DetectedBarcode | null>;
export type BarcodeDetectorKind = 'native' | 'zxing-wasm' | 'zxing' | 'injected';

export interface BarcodeDetectorHandle {
  kind: BarcodeDetectorKind;
  /** One live detection (~120 ms budget for the fallbacks). */
  detect: BarcodeDetect;
  /** A heavier pass over one still (~1.5 s budget for the fallbacks). */
  detectStill(source: StillSource): Promise<DetectedBarcode | null>;
}

interface NativeDetector {
  detect(source: HTMLVideoElement | StillSource): Promise<{ format: string; rawValue: string }[]>;
}
interface NativeDetectorCtor {
  new (opts: { formats: string[] }): NativeDetector;
  getSupportedFormats?(): Promise<string[]>;
}

/** Test seam (e2e): `window.__annachiBarcodeDetect = async () => ({ format, rawValue })`. */
type Injected = (video: HTMLVideoElement | StillSource) => Promise<{ format: string; rawValue: string } | null>;
/** Test seam (e2e): `window.__annachiBarcodeEngine = 'zxing'` skips the wasm decoder. */
type EngineChoice = 'zxing' | 'zxing-wasm' | undefined;

/** One raw detection -> a validated, canonical barcode, or null (QR, unknown format, bad check digit). */
export function toDetected(format: string, rawValue: string): DetectedBarcode | null {
  if (!(BARCODE_FORMATS as readonly string[]).includes(format)) return null;
  const gtin = normalizeGtin(rawValue, format);
  return gtin ? { format: format as BarcodeFormat, gtin } : null;
}

type Engine = (l: Luma) => Promise<{ format: BarcodeFormat; raw: string } | null> | { format: BarcodeFormat; raw: string } | null;

/** Full-resolution frame grabber + the crop plan, around a luminance decoder. */
function planned(kind: BarcodeDetectorKind, engine: Engine): BarcodeDetectorHandle {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const run = async (src: HTMLVideoElement | StillSource, w: number, h: number, heavy: boolean): Promise<DetectedBarcode | null> => {
    if (!ctx || !w || !h) return null;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(src, 0, 0, w, h);
    const plan = decodePlan(w, h, { heavy });
    const region = planRegion(plan);
    const luma = rgbaToLuma(ctx.getImageData(region.x, region.y, region.w, region.h).data, region.w, region.h);
    const r = await runAttempts(planWithin(plan, region), (a) => engine(attemptImage(luma, a)), heavy ? CAPTURE_BUDGET_MS : DECODE_BUDGET_MS);
    return r ? toDetected(r.format, r.raw) : null;
  };
  return {
    kind,
    detect: (v) => run(v, v.videoWidth, v.videoHeight, false),
    detectStill: (s) => run(s, s.width, s.height, true),
  };
}

export async function createBarcodeDetector(): Promise<BarcodeDetectorHandle | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  const w = window as unknown as { __annachiBarcodeDetect?: Injected; __annachiBarcodeEngine?: EngineChoice; BarcodeDetector?: NativeDetectorCtor };
  const injected = w.__annachiBarcodeDetect;
  if (typeof injected === 'function') {
    const det = async (v: HTMLVideoElement | StillSource) => {
      const r = await injected(v);
      return r ? toDetected(r.format, r.rawValue) : null;
    };
    return { kind: 'injected', detect: det, detectStill: det };
  }
  const Native = w.BarcodeDetector;
  if (Native) {
    try {
      const supported = (await Native.getSupportedFormats?.()) ?? [];
      const formats = BARCODE_FORMATS.filter((f) => supported.includes(f));
      if (formats.length > 0) {
        const det = new Native({ formats: [...formats] });
        const one = async (src: HTMLVideoElement | StillSource) => {
          for (const r of await det.detect(src)) {
            const d = toDetected(r.format, r.rawValue);
            if (d) return d;
          }
          return null;
        };
        return { kind: 'native', detect: one, detectStill: one };
      }
    } catch {
      // fall through to the bundled decoders
    }
  }
  if (w.__annachiBarcodeEngine !== 'zxing') {
    try {
      const { createZxingWasmDecoder } = await import('./zxingWasmDecode');
      return planned('zxing-wasm', await createZxingWasmDecoder());
    } catch {
      // the .wasm could not be fetched / compiled: the pure JS decoder below
    }
  }
  try {
    const { createZxingLumaDecoder } = await import('./zxingDecode');
    return planned('zxing', createZxingLumaDecoder());
  } catch {
    return null;
  }
}
