/// <reference types="node" />
// Scan-fix: the pure frame pieces of the barcode decoders, plus a decode of a synthetic blurred,
// small barcode that the old pipeline (whole frame downscaled to 960 px) could not read.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  attemptImage,
  centreBand,
  centreCrop,
  cropLuma,
  DECODE_BUDGET_MS,
  decodePlan,
  MAX_SCAN_INTERVAL_MS,
  MIN_SCAN_INTERVAL_MS,
  nextScanDelay,
  planRegion,
  planWithin,
  rgbaToLuma,
  rotate180,
  runAttempts,
  runStillAttempts,
  attemptArea,
  STILL_CHECK_ATTEMPTS,
  CAPTURE_BUDGET_MS,
  sharpenAcrossBars,
  smoothAlongBars,
  upscale2x,
  type Luma,
} from '../barcodeFrames';
import { createZxingLumaDecoder } from '../zxingDecode';

const luma = (w: number, h: number, f: (x: number, y: number) => number): Luma => {
  const data = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = f(x, y);
  return { data, width: w, height: h };
};

// ---- a synthetic EAN-13 frame (same construction as the benchmark generator) -----------------
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PAR = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
function ean13Bits(code: string): string {
  const d = [...code].map(Number);
  let bits = '101';
  [...PAR[d[0]!]!].forEach((p, i) => (bits += (p === 'L' ? L : G)[d[i + 1]!]));
  bits += '01010';
  for (let i = 7; i < 13; i++) bits += R[d[i]!];
  return bits + '101';
}
/** W x H grey frame, barcode `frac` of the width in the centre, box-blurred `blur` px horizontally. */
function frame(code: string, W: number, H: number, frac: number, blur: number): Luma {
  const bits = ean13Bits(code);
  const modules = bits.length + 22;
  const bw = W * frac;
  const mod = bw / modules;
  const x0 = (W - bw) / 2;
  const y0 = H / 2 - bw * 0.2;
  const y1 = H / 2 + bw * 0.2;
  const ink = (x: number): number => {
    // coverage of the pixel [x, x+1) by bars, for anti-aliasing
    let c = 0;
    for (let s = 0; s < 4; s++) {
      const m = Math.floor((x + (s + 0.5) / 4 - x0) / mod) - 11;
      if (m >= 0 && m < bits.length && bits[m] === '1') c += 0.25;
    }
    return c;
  };
  const row = Array.from({ length: W }, (_, x) => 235 - 200 * ink(x));
  const blurred = row.map((_, x) => {
    let a = 0;
    let n = 0;
    for (let k = -blur; k <= blur; k++) {
      if (row[x + k] === undefined) continue;
      a += row[x + k]!;
      n++;
    }
    return a / n;
  });
  return luma(W, H, (x, y) => (y >= y0 && y <= y1 && x >= x0 && x <= x0 + bw ? blurred[x]! : 170));
}
/** The old pipeline: the whole frame scaled to 960 px (nearest-ish bilinear), decoded once. */
function oldDownscale(l: Luma): Luma {
  const k = 960 / Math.max(l.width, l.height);
  const w = Math.round(l.width * k);
  const h = Math.round(l.height * k);
  return luma(w, h, (x, y) => {
    const fx = Math.min(l.width - 1, (x + 0.5) / k - 0.5);
    const fy = Math.min(l.height - 1, Math.round((y + 0.5) / k - 0.5));
    const x0 = Math.floor(fx);
    const t = fx - x0;
    return l.data[fy * l.width + x0]! * (1 - t) + l.data[fy * l.width + Math.min(l.width - 1, x0 + 1)]! * t;
  });
}

describe('frame geometry', () => {
  it('centre band and crop sit in the middle and inside the frame', () => {
    expect(centreBand(1920, 1080)).toEqual({ x: 0, y: 270, w: 1920, h: 540 });
    expect(centreCrop(1920, 1080)).toEqual({ x: 480, y: 356, w: 960, h: 367 });
    expect(centreBand(1, 1)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('the live plan: band native then crop 2x, smoothed then sharpened, then upside down; heavy adds the whole frame', () => {
    const p = decodePlan(1280, 720);
    expect(p.map((a) => `${a.scale}${a.prep[1]}${a.rotate180 ? 'R' : ''}`)).toEqual(['1m', '1h', '2m', '2h', '1mR', '1hR', '2mR', '2hR']);
    const heavy = decodePlan(1280, 720, { heavy: true });
    expect(heavy.length).toBe(16);
    expect(heavy.some((a) => a.rect.w === 1280 && a.rect.h === 720)).toBe(true);
  });

  it('planRegion / planWithin: only the band is read for a live frame, rects re-based on it', () => {
    const p = decodePlan(1920, 1080);
    const region = planRegion(p);
    expect(region).toEqual(centreBand(1920, 1080));
    const within = planWithin(p, region);
    expect(within[0]!.rect).toEqual({ x: 0, y: 0, w: 1920, h: 540 });
    expect(within.every((a) => a.rect.x >= 0 && a.rect.y >= 0 && a.rect.y + a.rect.h <= region.h)).toBe(true);
  });
});

describe('pixel helpers', () => {
  const img = luma(4, 3, (x, y) => y * 4 + x);
  it('cropLuma', () => expect([...cropLuma(img, { x: 1, y: 1, w: 2, h: 2 }).data]).toEqual([5, 6, 9, 10]));
  it('rotate180', () => expect([...rotate180(img).data]).toEqual([...img.data].reverse()));
  it('upscale2x doubles both sides and keeps the corners', () => {
    const u = upscale2x(img);
    expect([u.width, u.height]).toEqual([8, 6]);
    expect(u.data[0]).toBe(0);
    expect(u.data[u.data.length - 1]).toBe(11);
  });
  it('rgbaToLuma uses the BT.601 weights', () => {
    const l = rgbaToLuma(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]), 3, 1);
    expect([...l.data]).toEqual([255, 0, 76]);
  });
  it('smoothAlongBars keeps vertical bars and averages vertical noise', () => {
    const bars = luma(6, 9, (x, y) => (x % 2 ? 200 : 20) + (y % 2 ? 10 : -10));
    const s = smoothAlongBars(bars, 4);
    expect(Math.abs(s.data[4 * 6 + 1]! - 200)).toBeLessThanOrEqual(2);
    expect(Math.abs(s.data[4 * 6]! - 20)).toBeLessThanOrEqual(2);
  });
  it('sharpenAcrossBars restores contrast of a blurred narrow bar', () => {
    const soft = luma(9, 1, (x) => [150, 150, 150, 120, 100, 120, 150, 150, 150][x]!);
    const s = sharpenAcrossBars(soft, 3, 1.5);
    expect(s.data[4]!).toBeLessThan(100);
    expect(s.data[0]!).toBeGreaterThanOrEqual(150);
  });
});

describe('time budget and adaptive rate', () => {
  it('runAttempts stops at the budget (checked between attempts) but always runs the first', async () => {
    let t = 0;
    const tried: number[] = [];
    const plan = decodePlan(100, 100);
    const r = await runAttempts(plan, (a) => {
      tried.push(plan.indexOf(a));
      t += 70;
      return null;
    }, DECODE_BUDGET_MS, () => t);
    expect(r).toBeNull();
    expect(tried).toEqual([0, 1]);
    expect(await runAttempts(plan, async (a) => (plan.indexOf(a) === 2 ? 'hit' : null), 1e9)).toBe('hit');
  });
  it('nextScanDelay', () => {
    expect(nextScanDelay(10)).toBe(MIN_SCAN_INTERVAL_MS);
    expect(nextScanDelay(100)).toBe(250);
    expect(nextScanDelay(5000)).toBe(MAX_SCAN_INTERVAL_MS);
  });
});

describe('scan UX: a captured still is read from at least two crops / scales', () => {
  const plan = decodePlan(1920, 1080, { heavy: true });
  it('after a hit, the same area is skipped and a different one is tried; two hits from different areas', async () => {
    const tried: string[] = [];
    const hits = await runStillAttempts(plan, (a) => {
      tried.push(attemptArea(a));
      return 'X';
    }, CAPTURE_BUDGET_MS);
    expect(hits).toEqual(['X', 'X']);
    expect(new Set(tried).size).toBe(2);
    expect(tried).toEqual([attemptArea(plan[0]!), attemptArea(plan[2]!)]);
  });
  it('the second-area check runs even when the first hit used up the budget', async () => {
    let t = 0;
    const tried: number[] = [];
    const hits = await runStillAttempts(plan, (a) => {
      tried.push(plan.indexOf(a));
      t += 2000; // every attempt is slow
      return plan.indexOf(a) === 0 ? 'A' : null;
    }, CAPTURE_BUDGET_MS, () => t);
    expect(hits).toEqual(['A']);
    expect(tried).toEqual([0, 2, 3]); // the two attempts of the next area, then the budget stops it
    expect(tried.length - 1).toBe(STILL_CHECK_ATTEMPTS);
  });
  it('returns both codes when two areas read different numbers (the caller refuses them)', async () => {
    const hits = await runStillAttempts(plan, (a) => (plan.indexOf(a) === 1 ? '6291007901085' : plan.indexOf(a) === 2 ? '2291001901085' : null), 1e9);
    expect(hits).toEqual(['6291007901085', '2291001901085']);
  });
  it('nothing decoded: no hits, stops at the budget', async () => {
    let t = 0;
    const hits = await runStillAttempts(plan, () => {
      t += 1000;
      return null;
    }, CAPTURE_BUDGET_MS, () => t);
    expect(hits).toEqual([]);
  });
});

describe('decode (zxing-js fallback) on a synthetic 720p frame, barcode 25% of the width, blurred (3 px box)', () => {
  const code = '2001234567893';
  const f = frame(code, 1280, 720, 0.25, 1);
  const dec = createZxingLumaDecoder();
  it('the old pipeline (whole frame at 960 px) misses it', () => {
    expect(dec(oldDownscale(f))).toBeNull();
  });
  it('the new plan reads it from the full-resolution frame', async () => {
    const plan = decodePlan(f.width, f.height);
    const region = planRegion(plan);
    const band = cropLuma(f, region);
    const r = await runAttempts(planWithin(plan, region), (a) => dec(attemptImage(band, a)), 10_000);
    expect(r).toEqual({ format: 'ean_13', raw: code });
  });
});

describe('zxing-wasm is served from our origin', () => {
  it('public/zxing/<version>/zxing_reader.wasm is byte-identical to the installed package', async () => {
    const root = process.cwd(); // vitest runs from the repo root
    const pkg = JSON.parse(readFileSync(join(root, 'node_modules/zxing-wasm/package.json'), 'utf8')) as { version: string };
    const { ZXING_WASM_VERSION, ZXING_WASM_PATH } = await import('../zxingWasmDecode');
    expect(ZXING_WASM_VERSION).toBe(pkg.version);
    const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
    expect(sha(join(root, 'public', ZXING_WASM_PATH))).toBe(sha(join(root, 'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm')));
  });
  it('wasmUrl is same-origin, never a CDN', async () => {
    const { wasmUrl } = await import('../zxingWasmDecode');
    expect(wasmUrl('http://localhost:8081')).toBe('http://localhost:8081/zxing/3.1.8/zxing_reader.wasm');
    expect(wasmUrl('https://shop.example/')).toBe('https://shop.example/zxing/3.1.8/zxing_reader.wasm');
  });
});
