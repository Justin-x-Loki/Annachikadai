// Second fallback barcode decoder (@zxing/library, pure JS): used only when the zxing-wasm module
// cannot be loaded. Loaded lazily by barcodeDetector.ts with import(), a separate chunk. Bundled
// from npm, no CDN and no runtime download. Only the EAN / UPC readers are imported (deep paths).
import BarcodeFormat from '@zxing/library/esm/core/BarcodeFormat';
import BinaryBitmap from '@zxing/library/esm/core/BinaryBitmap';
import GlobalHistogramBinarizer from '@zxing/library/esm/core/common/GlobalHistogramBinarizer';
import HybridBinarizer from '@zxing/library/esm/core/common/HybridBinarizer';
import DecodeHintType from '@zxing/library/esm/core/DecodeHintType';
import MultiFormatUPCEANReader from '@zxing/library/esm/core/oned/MultiFormatUPCEANReader';
import RGBLuminanceSource from '@zxing/library/esm/core/RGBLuminanceSource';

import type { BarcodeFormat as Format } from '@shared/barcode.ts';

import type { Luma } from './barcodeFrames';

const FORMAT_OF = new Map<BarcodeFormat, Format>([
  [BarcodeFormat.EAN_13, 'ean_13'],
  [BarcodeFormat.EAN_8, 'ean_8'],
  [BarcodeFormat.UPC_A, 'upc_a'],
  [BarcodeFormat.UPC_E, 'upc_e'],
]);

/** TRY_HARDER + the EAN / UPC hints; a hybrid (local) threshold first, then a global one, which
 *  holds up better on blurred bars. */
export function createZxingLumaDecoder(): (l: Luma) => { format: Format; raw: string } | null {
  const hints = new Map<DecodeHintType, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, [...FORMAT_OF.keys()]],
    [DecodeHintType.TRY_HARDER, true],
  ]);
  const reader = new MultiFormatUPCEANReader(hints);
  const once = (l: Luma, global: boolean) => {
    try {
      const src = new RGBLuminanceSource(l.data, l.width, l.height);
      const result = reader.decode(new BinaryBitmap(global ? new GlobalHistogramBinarizer(src) : new HybridBinarizer(src)), hints);
      const format = FORMAT_OF.get(result.getBarcodeFormat());
      return format ? { format, raw: result.getText() } : null;
    } catch {
      return null; // NotFound / checksum / format errors: nothing in this image
    } finally {
      reader.reset();
    }
  };
  return (l) => once(l, false) ?? once(l, true);
}
