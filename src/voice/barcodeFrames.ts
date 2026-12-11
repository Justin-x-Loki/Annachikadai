// Pure frame helpers for the barcode decoders (scan-fix, unit-tested, also used by the decode-rate
// benchmark). No DOM: everything works on 8-bit luminance arrays.
//
// Why: the first decoder downscaled the whole webcam frame to 960 px and decoded that once. A
// laptop webcam with poor autofocus already blurs a bar to 2–3 px; halving it again loses the
// barcode. Now each attempt decodes crops of the FULL-resolution frame: a centre band (where the
// on-screen guide box asks the owner to hold the pack) at native resolution, and a 2x-upscaled
// centre crop for a small / far barcode; each also upside down. Every crop is smoothed along the
// bars (vertical box filter: sensor noise down, bars untouched) and tried again sharpened across
// the bars (horizontal unsharp mask: blurred narrow bars get their contrast back). Attempts stop at
// a time budget. See handoff-scanfix.md for the decode-rate table that chose this.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Luma {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface DecodeAttempt {
  /** Area of the frame (pixels of the full-resolution frame). */
  rect: Rect;
  /** 1 = native resolution, 2 = upscaled 2x (bilinear). */
  scale: 1 | 2;
  /** Read upside down (rotated 180°). */
  rotate180: boolean;
  /** 'smooth': vertical box filter only; 'sharpen': then a horizontal unsharp mask. */
  prep: 'smooth' | 'sharpen';
}

/** Per detection, ~120 ms of decoding at most (the live loop adapts its rate to what it took). */
export const DECODE_BUDGET_MS = 120;
/** A captured still gets a much longer, heavier pass. */
export const CAPTURE_BUDGET_MS = 1500;
/** Live loop: wait at least this long between detections, and at most this long. */
export const MIN_SCAN_INTERVAL_MS = 150;
export const MAX_SCAN_INTERVAL_MS = 600;

/** ITU-R BT.601 luma of RGBA pixels, the same weights as the old decoder. */
export function rgbaToLuma(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Luma {
  const n = width * height;
  const out = new Uint8ClampedArray(n);
  for (let i = 0, j = 0; j < n; i += 4, j++) out[j] = (rgba[i]! * 77 + rgba[i + 1]! * 150 + rgba[i + 2]! * 29) >> 8;
  return { data: out, width, height };
}

const clampRect = (r: Rect, w: number, h: number): Rect => {
  const x = Math.max(0, Math.min(w - 1, Math.round(r.x)));
  const y = Math.max(0, Math.min(h - 1, Math.round(r.y)));
  return { x, y, w: Math.max(1, Math.min(w - x, Math.round(r.w))), h: Math.max(1, Math.min(h - y, Math.round(r.h))) };
};

/** The centre band: the full width, the middle `frac` of the height (the guide box sits there). */
export function centreBand(width: number, height: number, frac = 0.5): Rect {
  const h = height * frac;
  return clampRect({ x: 0, y: (height - h) / 2, w: width, h }, width, height);
}

/** A centre crop of `fw` x `fh` of the frame. */
export function centreCrop(width: number, height: number, fw = 0.5, fh = 0.34): Rect {
  const w = width * fw;
  const h = height * fh;
  return clampRect({ x: (width - w) / 2, y: (height - h) / 2, w, h }, width, height);
}

/**
 * The attempts for one frame, cheapest and most likely first:
 *   centre band at native resolution, then the centre crop upscaled 2x (a small or far barcode:
 *   thin bars get more pixels), each smoothed, then sharpened; then the same upside down.
 *   heavy (a captured still): also the whole frame and a tighter 2x crop.
 * Each attempt is cut short by the caller's time budget.
 */
export function decodePlan(width: number, height: number, opts: { heavy?: boolean } = {}): DecodeAttempt[] {
  const band = centreBand(width, height);
  const crop = centreCrop(width, height);
  const areas: { rect: Rect; scale: 1 | 2 }[] = [
    { rect: band, scale: 1 },
    { rect: crop, scale: 2 },
  ];
  if (opts.heavy) {
    areas.push({ rect: { x: 0, y: 0, w: width, h: height }, scale: 1 }, { rect: centreCrop(width, height, 0.34, 0.25), scale: 2 });
  }
  const plan: DecodeAttempt[] = [];
  for (const rotate of [false, true]) {
    for (const a of areas) {
      plan.push({ ...a, rotate180: rotate, prep: 'smooth' }, { ...a, rotate180: rotate, prep: 'sharpen' });
    }
  }
  return plan;
}

/** The smallest rectangle holding every attempt's area (only that part of the frame is read). */
export function planRegion(plan: readonly DecodeAttempt[]): Rect {
  const x = Math.min(...plan.map((a) => a.rect.x));
  const y = Math.min(...plan.map((a) => a.rect.y));
  const r = Math.max(...plan.map((a) => a.rect.x + a.rect.w));
  const b = Math.max(...plan.map((a) => a.rect.y + a.rect.h));
  return { x, y, w: r - x, h: b - y };
}

/** The plan with its areas relative to `region` (the luminance image holds only that region). */
export function planWithin(plan: readonly DecodeAttempt[], region: Rect): DecodeAttempt[] {
  return plan.map((a) => ({ ...a, rect: { ...a.rect, x: a.rect.x - region.x, y: a.rect.y - region.y } }));
}

/** Copies `rect` out of a luminance image. */
export function cropLuma(src: Luma, rect: Rect): Luma {
  const r = clampRect(rect, src.width, src.height);
  const out = new Uint8ClampedArray(r.w * r.h);
  for (let y = 0; y < r.h; y++) {
    const from = (r.y + y) * src.width + r.x;
    out.set(src.data.subarray(from, from + r.w), y * r.w);
  }
  return { data: out, width: r.w, height: r.h };
}

/** Bilinear 2x upscale. */
export function upscale2x(src: Luma): Luma {
  const { width: w, height: h, data } = src;
  const W = w * 2;
  const H = h * 2;
  const out = new Uint8ClampedArray(W * H);
  for (let Y = 0; Y < H; Y++) {
    const fy = Math.min(h - 1, Math.max(0, (Y + 0.5) / 2 - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(h - 1, y0 + 1);
    const ty = fy - y0;
    for (let X = 0; X < W; X++) {
      const fx = Math.min(w - 1, Math.max(0, (X + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(w - 1, x0 + 1);
      const tx = fx - x0;
      const a = data[y0 * w + x0]! * (1 - tx) + data[y0 * w + x1]! * tx;
      const b = data[y1 * w + x0]! * (1 - tx) + data[y1 * w + x1]! * tx;
      out[Y * W + X] = a * (1 - ty) + b * ty;
    }
  }
  return { data: out, width: W, height: H };
}

/** Rotated 180° (a pack held upside down). */
export function rotate180(src: Luma): Luma {
  const out = new Uint8ClampedArray(src.data.length);
  for (let i = 0, j = src.data.length - 1; j >= 0; i++, j--) out[i] = src.data[j]!;
  return { data: out, width: src.width, height: src.height };
}

/** Vertical box filter of radius `r` rows (bars are vertical: noise averages out, edges stay). */
export function smoothAlongBars(src: Luma, r = 4): Luma {
  const { width: w, height: h, data: d } = src;
  const out = new Uint8ClampedArray(d.length);
  for (let x = 0; x < w; x++) {
    let acc = 0;
    let n = 0;
    for (let y = 0; y <= r && y < h; y++) {
      acc += d[y * w + x]!;
      n++;
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n;
      const drop = y - r;
      const add = y + r + 1;
      if (drop >= 0) {
        acc -= d[drop * w + x]!;
        n--;
      }
      if (add < h) {
        acc += d[add * w + x]!;
        n++;
      }
    }
  }
  return { data: out, width: w, height: h };
}

/** Horizontal unsharp mask: v + amount * (v - box mean of radius `r`). */
export function sharpenAcrossBars(src: Luma, r = 3, amount = 1.5): Luma {
  const { width: w, height: h, data: d } = src;
  const out = new Uint8ClampedArray(d.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    let n = 0;
    for (let x = 0; x <= r && x < w; x++) {
      acc += d[row + x]!;
      n++;
    }
    for (let x = 0; x < w; x++) {
      const v = d[row + x]!;
      out[row + x] = v + amount * (v - acc / n);
      const drop = x - r;
      const add = x + r + 1;
      if (drop >= 0) {
        acc -= d[row + drop]!;
        n--;
      }
      if (add < w) {
        acc += d[row + add]!;
        n++;
      }
    }
  }
  return { data: out, width: w, height: h };
}

/** The luminance image for one attempt. */
export function attemptImage(frame: Luma, a: DecodeAttempt): Luma {
  let img = cropLuma(frame, a.rect);
  if (a.scale === 2) img = upscale2x(img);
  if (a.rotate180) img = rotate180(img);
  img = smoothAlongBars(img);
  return a.prep === 'sharpen' ? sharpenAcrossBars(img, a.scale === 2 ? 4 : 3) : img;
}

/** Live loop: next delay from how long the last detection took (slow machines scan less often). */
export function nextScanDelay(lastMs: number): number {
  return Math.round(Math.min(MAX_SCAN_INTERVAL_MS, Math.max(MIN_SCAN_INTERVAL_MS, lastMs * 2.5)));
}

/** Runs `attempts` in order until one returns a result or `budgetMs` has passed (checked between
 *  attempts; the first attempt always runs). `now` is injectable for tests. */
export async function runAttempts<T>(
  attempts: readonly DecodeAttempt[],
  tryOne: (a: DecodeAttempt) => T | null | Promise<T | null>,
  budgetMs: number,
  now: () => number = () => Date.now(),
): Promise<T | null> {
  const t0 = now();
  for (let i = 0; i < attempts.length; i++) {
    if (i > 0 && now() - t0 >= budgetMs) break;
    const r = await tryOne(attempts[i]!);
    if (r !== null) return r;
  }
  return null;
}

/** Attempts on the same crop and scale share a key (rotation / filter variants of one area). */
export function attemptArea(a: DecodeAttempt): string {
  return `${a.rect.x},${a.rect.y},${a.rect.w},${a.rect.h}@${a.scale}`;
}

/** After the first hit on a still, at least this many attempts on OTHER areas still run, even past
 *  the budget, so a still is always checked by a second crop / scale. */
export const STILL_CHECK_ATTEMPTS = 2;

/**
 * Scan UX: a captured still is decoded from at least two different crops / scales. Runs `attempts`
 * in order; after a hit, the rest of that area's attempts are skipped and the next different area
 * is tried (the first STILL_CHECK_ATTEMPTS of those ignore the budget). Stops at `want` hits from
 * different areas. Returns every hit in order; the caller decides whether they agree.
 */
export async function runStillAttempts<T>(
  attempts: readonly DecodeAttempt[],
  tryOne: (a: DecodeAttempt) => T | null | Promise<T | null>,
  budgetMs: number,
  now: () => number = () => Date.now(),
  want = 2,
): Promise<T[]> {
  const t0 = now();
  const hits: T[] = [];
  const done = new Set<string>();
  let checks = 0;
  for (let i = 0; i < attempts.length && hits.length < want; i++) {
    const a = attempts[i]!;
    const area = attemptArea(a);
    if (done.has(area)) continue;
    const overBudget = i > 0 && now() - t0 >= budgetMs;
    if (overBudget && (hits.length === 0 || checks >= STILL_CHECK_ATTEMPTS)) break;
    if (hits.length > 0) checks++;
    const r = await tryOne(a);
    if (r !== null) {
      hits.push(r);
      done.add(area);
    }
  }
  return hits;
}
