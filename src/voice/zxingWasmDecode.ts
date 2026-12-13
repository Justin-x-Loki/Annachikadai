// Barcode decoder for browsers without the native BarcodeDetector (desktop Chrome on Windows /
// Linux, Firefox): zxing-cpp compiled to WebAssembly (`zxing-wasm`, MIT), which read more blurred,
// low-contrast and small barcodes than @zxing/library on our synthetic webcam frames and gives up
// faster on frames with nothing to read (handoff-scanfix.md has the table).
//
// Loaded lazily by barcodeDetector.ts with import(), so neither this code nor the .wasm is part of
// the main bundle. The .wasm is served from OUR origin (public/zxing/<version>/), never from a CDN:
// the package's default locateFile points at jsDelivr, so it is always overridden here.
import { prepareZXingModule, readBarcodesFromImageData, type ReaderOptions } from 'zxing-wasm/reader';

import type { BarcodeFormat as Format } from '@shared/barcode.ts';

import type { Luma } from './barcodeFrames';

/** Must match node_modules/zxing-wasm (a unit test checks the copy in public/ against it). */
export const ZXING_WASM_VERSION = '3.1.8';
export const ZXING_WASM_PATH = `/zxing/${ZXING_WASM_VERSION}/zxing_reader.wasm`;

/** A slow network must not leave the camera without any decoder: fall back after this. */
const WASM_LOAD_TIMEOUT_MS = 8_000;

const FORMAT_OF: Record<string, Format> = { EAN13: 'ean_13', EAN8: 'ean_8', UPCA: 'upc_a', UPCE: 'upc_e' };

const OPTIONS: ReaderOptions = {
  formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
  maxNumberOfSymbols: 1,
};

/** Where the .wasm is fetched from: this page's origin. */
export function wasmUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}${ZXING_WASM_PATH}`;
}

function toImageData(l: Luma): ImageData {
  const rgba = new Uint8ClampedArray(l.width * l.height * 4);
  for (let i = 0, j = 0; i < l.data.length; i++, j += 4) {
    const v = l.data[i]!;
    rgba[j] = v;
    rgba[j + 1] = v;
    rgba[j + 2] = v;
    rgba[j + 3] = 255;
  }
  return new ImageData(rgba, l.width, l.height);
}

export type LumaDecoder = (l: Luma) => Promise<{ format: Format; raw: string } | null>;

/** Loads the module (one fetch of the .wasm from this origin). Rejects when it cannot be loaded,
 *  so the caller can fall back to @zxing/library. */
export async function createZxingWasmDecoder(): Promise<LumaDecoder> {
  const origin = typeof location !== 'undefined' ? location.origin : '';
  const ready = prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl(origin) : prefix + path),
    },
    fireImmediately: true,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('zxing-wasm load timeout')), WASM_LOAD_TIMEOUT_MS);
  });
  try {
    await Promise.race([ready, timeout]);
  } finally {
    clearTimeout(timer);
  }
  return async (l) => {
    const results = await readBarcodesFromImageData(toImageData(l), OPTIONS);
    for (const r of results) {
      const format = FORMAT_OF[r.format];
      if (r.isValid && format) return { format, raw: r.text };
    }
    return null;
  };
}
