// Fallback barcode decoder for browsers without the native BarcodeDetector (desktop Chrome on
// Linux / Windows, Firefox, Safari < 17). Loaded lazily by barcodeDetector.ts with import(), so
// it is a separate chunk and not part of the main bundle. Bundled from npm (@zxing/library), no
// CDN and no runtime download. Only the EAN / UPC readers are imported (deep paths), not QR.
import BarcodeFormat from '@zxing/library/esm/core/BarcodeFormat';
import BinaryBitmap from '@zxing/library/esm/core/BinaryBitmap';
import HybridBinarizer from '@zxing/library/esm/core/common/HybridBinarizer';
import DecodeHintType from '@zxing/library/esm/core/DecodeHintType';
import MultiFormatUPCEANReader from '@zxing/library/esm/core/oned/MultiFormatUPCEANReader';
import RGBLuminanceSource from '@zxing/library/esm/core/RGBLuminanceSource';

import type { BarcodeFormat as Format } from '@shared/barcode.ts';

const FORMAT_OF = new Map<BarcodeFormat, Format>([
  [BarcodeFormat.EAN_13, 'ean_13'],
  [BarcodeFormat.EAN_8, 'ean_8'],
  [BarcodeFormat.UPC_A, 'upc_a'],
  [BarcodeFormat.UPC_E, 'upc_e'],
]);

/** Long side of the frame the decoder sees: enough for a pack held at counter distance. */
const DECODE_MAX_SIDE = 960;

export function createZxingDecoder(): (video: HTMLVideoElement) => { format: Format; raw: string } | null {
  const hints = new Map<DecodeHintType, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, [...FORMAT_OF.keys()]],
    [DecodeHintType.TRY_HARDER, true],
  ]);
  const reader = new MultiFormatUPCEANReader(hints);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return (video) => {
    if (!ctx || !video.videoWidth || !video.videoHeight) return null;
    const k = Math.min(1, DECODE_MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(1, Math.round(video.videoWidth * k));
    const h = Math.max(1, Math.round(video.videoHeight * k));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const lum = new Uint8ClampedArray(w * h);
    for (let i = 0, j = 0; j < lum.length; i += 4, j++) lum[j] = (rgba[i]! * 77 + rgba[i + 1]! * 150 + rgba[i + 2]! * 29) >> 8;
    try {
      const result = reader.decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(lum, w, h))), hints);
      const format = FORMAT_OF.get(result.getBarcodeFormat());
      return format ? { format, raw: result.getText() } : null;
    } catch {
      return null; // NotFound / checksum / format errors: nothing in this frame
    } finally {
      reader.reset();
    }
  };
}
