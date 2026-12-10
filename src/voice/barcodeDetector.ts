// Barcode detection for the live camera preview (web). Native BarcodeDetector when the browser has
// it with the retail formats (Android Chrome, macOS / iOS Safari 17+); otherwise the bundled ZXing
// decoder, loaded lazily on first use so the main bundle stays small. EAN-13, EAN-8, UPC-A and UPC-E
// only: QR codes (UPI stickers, ads) are ignored. Every result is check-digit validated and
// normalised (barcode.ts) before the app sees it.
import { BARCODE_FORMATS, normalizeGtin, type BarcodeFormat } from '@shared/barcode.ts';

export interface DetectedBarcode {
  format: BarcodeFormat;
  /** Canonical digits (what products.gtin stores). */
  gtin: string;
}

export type BarcodeDetect = (video: HTMLVideoElement) => Promise<DetectedBarcode | null>;
export type BarcodeDetectorKind = 'native' | 'zxing' | 'injected';

interface NativeDetector {
  detect(source: HTMLVideoElement): Promise<{ format: string; rawValue: string }[]>;
}
interface NativeDetectorCtor {
  new (opts: { formats: string[] }): NativeDetector;
  getSupportedFormats?(): Promise<string[]>;
}

/** Test seam (e2e): `window.__annachiBarcodeDetect = async () => ({ format, rawValue })`. */
type Injected = (video: HTMLVideoElement) => Promise<{ format: string; rawValue: string } | null>;

/** One raw detection -> a validated, canonical barcode, or null (QR, unknown format, bad check digit). */
export function toDetected(format: string, rawValue: string): DetectedBarcode | null {
  if (!(BARCODE_FORMATS as readonly string[]).includes(format)) return null;
  const gtin = normalizeGtin(rawValue, format);
  return gtin ? { format: format as BarcodeFormat, gtin } : null;
}

export async function createBarcodeDetector(): Promise<{ detect: BarcodeDetect; kind: BarcodeDetectorKind } | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  const injected = (window as unknown as { __annachiBarcodeDetect?: Injected }).__annachiBarcodeDetect;
  if (typeof injected === 'function') {
    return {
      kind: 'injected',
      detect: async (v) => {
        const r = await injected(v);
        return r ? toDetected(r.format, r.rawValue) : null;
      },
    };
  }
  const Native = (window as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector;
  if (Native) {
    try {
      const supported = (await Native.getSupportedFormats?.()) ?? [];
      const formats = BARCODE_FORMATS.filter((f) => supported.includes(f));
      if (formats.length > 0) {
        const det = new Native({ formats: [...formats] });
        return {
          kind: 'native',
          detect: async (v) => {
            for (const r of await det.detect(v)) {
              const d = toDetected(r.format, r.rawValue);
              if (d) return d;
            }
            return null;
          },
        };
      }
    } catch {
      // fall through to the bundled decoder
    }
  }
  try {
    const { createZxingDecoder } = await import('./zxingDecode');
    const decode = createZxingDecoder();
    return {
      kind: 'zxing',
      detect: async (v) => {
        const r = decode(v);
        return r ? toDetected(r.format, r.raw) : null;
      },
    };
  } catch {
    return null;
  }
}
