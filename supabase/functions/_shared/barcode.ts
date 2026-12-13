// Retail barcodes (EAN-13, EAN-8, UPC-A, UPC-E), pure and shared by the app (camera scanning) and the
// voice function (request validation). Same rules as migration 0019: 8, 12, 13 or 14 digits with a
// valid GS1 mod-10 check digit. The canonical form is what products.gtin stores:
//   UPC-A (12)          -> '0' + 12 digits (the same code read as EAN-13)
//   GTIN-14 with a 0    -> the last 13 digits
//   UPC-E (8, format known) -> expanded to UPC-A, then as above
//   EAN-8, EAN-13, other GTIN-14 -> unchanged

export type BarcodeFormat = 'ean_13' | 'ean_8' | 'upc_a' | 'upc_e';
export const BARCODE_FORMATS: readonly BarcodeFormat[] = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];

const LENGTHS = new Set([8, 12, 13, 14]);

/** GS1 mod-10 check digit for the digits before it. */
export function gtinCheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const d = body.charCodeAt(body.length - 1 - i) - 48;
    sum += d * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

/** True for 8, 12, 13 or 14 digits whose last digit is the right check digit. */
export function isValidGtin(code: string): boolean {
  if (!/^\d+$/.test(code) || !LENGTHS.has(code.length)) return false;
  return gtinCheckDigit(code.slice(0, -1)) === code.charCodeAt(code.length - 1) - 48;
}

/** UPC-E (8 digits: number system 0/1, 6 digits, check) -> UPC-A (12), or null when not valid. */
export function expandUpcE(code: string): string | null {
  if (!/^[01]\d{7}$/.test(code)) return null;
  const ns = code[0]!;
  const d = code.slice(1, 7);
  const check = code[7]!;
  const last = d[5]!;
  let body: string;
  if (last <= '2') body = `${d[0]}${d[1]}${last}0000${d[2]}${d[3]}${d[4]}`;
  else if (last === '3') body = `${d[0]}${d[1]}${d[2]}00000${d[3]}${d[4]}`;
  else if (last === '4') body = `${d[0]}${d[1]}${d[2]}${d[3]}00000${d[4]}`;
  else body = `${d[0]}${d[1]}${d[2]}${d[3]}${d[4]}0000${last}`;
  const upcA = `${ns}${body}${check}`;
  return isValidGtin(upcA) ? upcA : null;
}

/**
 * A scanned or sent code -> canonical digits, or null when it is not a valid retail barcode.
 * `format` matters only for 8 digits: 'upc_e' is expanded, anything else is read as EAN-8.
 */
export function normalizeGtin(raw: string | null | undefined, format?: string | null): string | null {
  const code = (raw ?? '').trim();
  if (!/^\d+$/.test(code)) return null;
  if (format === 'upc_e' && code.length === 8) {
    const a = expandUpcE(code);
    return a ? `0${a}` : null;
  }
  if (!isValidGtin(code)) return null;
  if (code.length === 12) return `0${code}`;
  if (code.length === 14 && code.startsWith('0')) return code.slice(1);
  return code;
}

/** "8901063…" for chips and spoken lines: the first 7 digits (company prefix) and an ellipsis. */
export function shortGtin(code: string): string {
  return code.length > 8 ? `${code.slice(0, 7)}…` : code;
}
