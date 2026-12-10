// Optional, OFF by default: an unknown barcode looked up in Open Food Facts (function secret
// BARCODE_LOOKUP=openfoodfacts), used only to prefill the add_product draft when the photo could
// not be read or was read with low confidence. The response is untrusted data from the internet:
//   * only product_name, brands and quantity are read, each stripped of control / bidi characters
//     and capped in length; nothing else in the response is looked at;
//   * it is never sent to a model, never used as a product id, a price or a stock number;
//   * the item it describes always goes to the confirm card (add_product needs_confirm), and its
//     name is never allowed to lock a catalogue match (near matches become "did you mean" chips).
// Any failure, a slow answer (2 s), a big body or a missing name -> null, never an error.
import { isValidGtin } from '../barcode.ts';
import type { Unit } from '../contracts/types.ts';
import type { VisionRead } from './vision.ts';

export const BARCODE_LOOKUP_TIMEOUT_MS = 2_000;
export const OFF_MAX_BODY_CHARS = 64_000;
/** A reading from a barcode database is worth less than a confident photo read. */
export const BARCODE_READ_CONFIDENCE = 0.5;
/** Photo reads below this are replaced by the barcode database's name, brand and pack. */
export const LOW_VISION_CONFIDENCE = 0.6;

export function barcodeLookupEnabled(mode: string | undefined | null): boolean {
  return (mode ?? '').trim().toLowerCase() === 'openfoodfacts';
}

export function openFoodFactsUrl(gtin: string): string {
  return `https://world.openfoodfacts.org/api/v2/product/${gtin}.json?fields=product_name,brands,quantity`;
}

// C0 / C1 controls, zero-width and bidi override characters.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

/** A string field from untrusted JSON: no control characters, single spaces, at most `max` chars. */
export function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.slice(0, max * 4).replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return s.length > 0 ? s : null;
}

const UNIT_OF: Record<string, Unit> = { g: 'g', gm: 'g', gr: 'g', grams: 'g', kg: 'kg', ml: 'ml', l: 'l', ltr: 'l', lt: 'l' };

/** "130 g" / "1 L" / "500ml" -> pack; anything else -> nulls. */
export function parsePackQuantity(q: string | null): { pack_size: number | null; unit: Unit | null } {
  const m = q ? /^\s*(\d{1,5}(?:[.,]\d{1,3})?)\s*([a-zA-Z]{1,6})\b/.exec(q) : null;
  const unit = m ? UNIT_OF[m[2]!.toLowerCase()] : undefined;
  const size = m ? Number(m[1]!.replace(',', '.')) : NaN;
  return unit && size > 0 && size <= 100_000 ? { pack_size: size, unit } : { pack_size: null, unit: null };
}

/** Looks the barcode up when enabled; a VisionRead-shaped reading (no MRP, no expiry) or null. */
export async function lookupBarcode(
  gtin: string,
  opts: { mode?: string | null; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<VisionRead | null> {
  if (!barcodeLookupEnabled(opts.mode) || !isValidGtin(gtin)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? BARCODE_LOOKUP_TIMEOUT_MS);
  try {
    const res = await (opts.fetchImpl ?? fetch)(openFoodFactsUrl(gtin), {
      headers: { Accept: 'application/json', 'User-Agent': 'Annachikadai/1.0' },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > OFF_MAX_BODY_CHARS) return null;
    const body = JSON.parse(text) as unknown;
    const product = body && typeof body === 'object' ? (body as { product?: unknown }).product : undefined;
    if (!product || typeof product !== 'object') return null;
    const p = product as Record<string, unknown>;
    const name = cleanText(p.product_name, 80);
    if (!name) return null;
    const brands = cleanText(p.brands, 120);
    const brand = brands ? cleanText(brands.split(',')[0], 40) : null;
    const { pack_size, unit } = parsePackQuantity(cleanText(p.quantity, 30));
    return { name, brand, pack_size, unit, is_loose: false, mrp_paise: null, expiry: null, confidence: BARCODE_READ_CONFIDENCE };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
