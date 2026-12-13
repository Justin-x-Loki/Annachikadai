// Camera barcode debouncer (pure, unit-tested). A code is accepted only after the same valid code
// is read in `agree` separate frames with no other valid code read in between (empty frames in
// between do not break the run, another code resets it), each read within CONFIRM_WINDOW_MS of the
// previous one. The accepted code then stays "current" while it keeps being seen; once it has not
// been seen for `ttlMs` it is no longer current, so an old pack never rides along with a later
// command about something else. A different code replaces the accepted one only after its own
// `agree` reads in a row; a single stray read of another code never does.
//
// Scan UX (webcam test): the wasm / JS decoders sometimes return a WRONG number on a noisy frame
// whose EAN check digit still passes (~1 in 10 random misreads do). Seen: real 6291007901085, chip
// 2291001…, request 4291261907085. So the live decoders need 3 agreeing frames
// (BARCODE_AGREE_DECODER); the platform BarcodeDetector is far more reliable and needs 2
// (BARCODE_AGREE_NATIVE, the old rule and the default). A captured still is checked with
// `stillAgreement`; a typed code is `force`d (check digit validated by the caller).
export const BARCODE_CONFIRM_WINDOW_MS = 1500;
export const BARCODE_TTL_MS = 8000;
/** Detection runs at about 5 frames a second. */
export const BARCODE_SCAN_INTERVAL_MS = 200;
/** Agreeing reads needed from the bundled zxing decoders (wasm / JS). */
export const BARCODE_AGREE_DECODER = 3;
/** Agreeing reads needed from the platform BarcodeDetector. */
export const BARCODE_AGREE_NATIVE = 2;

export class BarcodeDebouncer {
  private candidate: { code: string; count: number; at: number } | null = null;
  private accepted: { code: string; seen: number; sticky?: boolean } | null = null;
  private agree: number;

  constructor(
    private readonly ttlMs: number = BARCODE_TTL_MS,
    agree: number = BARCODE_AGREE_NATIVE,
  ) {
    this.agree = Math.max(1, Math.floor(agree));
  }

  /** How many agreeing reads accept a code (set once the detector kind is known). */
  setAgreement(n: number): void {
    this.agree = Math.max(1, Math.floor(n));
    this.candidate = null;
  }

  get agreement(): number {
    return this.agree;
  }

  /**
   * One frame's result: a canonical, already validated code, or null when nothing was read.
   * Returns the code when this frame makes it the accepted one (a new acceptance), else null.
   */
  push(code: string | null, now: number): string | null {
    if (!code) return null;
    if (this.accepted?.code === code) {
      // The accepted code seen again: fresh, and any stray other code's run is broken.
      this.accepted.seen = now;
      this.candidate = null;
      return null;
    }
    const c = this.candidate;
    if (c && c.code === code && now - c.at <= BARCODE_CONFIRM_WINDOW_MS) {
      c.count += 1;
      c.at = now;
    } else {
      this.candidate = { code, count: 1, at: now };
    }
    if (this.candidate!.count >= this.agree) {
      this.accepted = { code, seen: now };
      this.candidate = null;
      return code;
    }
    return null;
  }

  /**
   * Scan-fix: a code the owner typed, or read from a captured still. Accepted at once and "sticky":
   * it stays current until another code is accepted or the sheet resets, not just for ttlMs.
   */
  force(code: string, now: number): void {
    this.accepted = { code, seen: now, sticky: true };
    this.candidate = null;
  }

  /** The accepted code while it is fresh (seen within ttlMs, or forced), else null. */
  current(now: number): string | null {
    if (!this.accepted) return null;
    return this.accepted.sticky || now - this.accepted.seen <= this.ttlMs ? this.accepted.code : null;
  }

  reset(): void {
    this.candidate = null;
    this.accepted = null;
  }
}

/**
 * A captured still decoded from several crops / scales: the code when every successful decode
 * agrees (one decode alone is accepted: the still is sharp and was read with the heavy pass), null
 * when nothing decoded or two decodes disagree (one of them is a misread: ask for another photo).
 */
export function stillAgreement(codes: readonly (string | null | undefined)[]): string | null {
  const read = codes.filter((c): c is string => typeof c === 'string' && c.length > 0);
  if (read.length === 0) return null;
  return read.every((c) => c === read[0]) ? read[0]! : null;
}
