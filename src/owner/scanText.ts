// Scan UX: the words of the "Scan item" sheet (pure, unit-tested). The full barcode on the chip,
// and the one line that says what a receipt / new item did.
import { t } from '@/lib/i18n.ts';

/**
 * Every digit of a barcode, grouped so it can be read against the print under the bars:
 * EAN-13 "6 291007 901085", EAN-8 "9638 5074", UPC-A "0 36000 29145 2", GTIN-14 "1 2 345678 901234"
 * style groups; anything else as it is. Never truncated.
 */
export function groupGtin(code: string): string {
  const d = code.replace(/\D/g, '');
  if (d !== code) return code;
  if (d.length === 13) return `${d.slice(0, 1)} ${d.slice(1, 7)} ${d.slice(7)}`;
  if (d.length === 8) return `${d.slice(0, 4)} ${d.slice(4)}`;
  if (d.length === 12) return `${d.slice(0, 1)} ${d.slice(1, 6)} ${d.slice(6, 11)} ${d.slice(11)}`;
  if (d.length === 14) return `${d.slice(0, 1)} ${d.slice(1, 2)} ${d.slice(2, 8)} ${d.slice(8)}`;
  return d;
}

/** What one receipt did, for the scan sheet's result line. */
export interface ReceivedLine {
  name: string;
  qty: string;
  stock: string;
}

/** "Matched: Britannia Milk Bikis 100 g, +10. Stock 34." per item, or null when nothing was received. */
export function matchedText(lines: readonly ReceivedLine[]): string | null {
  if (lines.length === 0) return null;
  return lines.map((l) => t('scan.resultMatched', { name: l.name, qty: l.qty, stock: l.stock })).join(' ');
}

/** After create_product from the scan sheet: "New item added: …" or "Matched: … already in your shop". */
export function createdText(name: string, created: boolean, stock: string, barcodeSaved: boolean): string {
  const head = created ? t('scan.resultNew', { name, stock }) : t('scan.resultExists', { name });
  return barcodeSaved ? `${head} ${t('scan.resultBarcodeSaved')}` : head;
}
