// Camera barcode debouncer (pure, unit-tested). A code is accepted only after the same valid code
// is read twice in a row (empty frames in between do not break the run, another code does), within
// CONFIRM_WINDOW_MS. The accepted code then stays "current" while it keeps being seen; once it has
// not been seen for `ttlMs` it is no longer current, so an old pack never rides along with a later
// command about something else.
export const BARCODE_CONFIRM_WINDOW_MS = 1500;
export const BARCODE_TTL_MS = 8000;
/** Detection runs at about 5 frames a second. */
export const BARCODE_SCAN_INTERVAL_MS = 200;

export class BarcodeDebouncer {
  private candidate: { code: string; at: number } | null = null;
  private accepted: { code: string; seen: number; sticky?: boolean } | null = null;

  constructor(private readonly ttlMs: number = BARCODE_TTL_MS) {}

  /**
   * One frame's result: a canonical, already validated code, or null when nothing was read.
   * Returns the code when this frame makes it the accepted one (a new acceptance), else null.
   */
  push(code: string | null, now: number): string | null {
    if (!code) return null;
    if (this.accepted?.code === code) {
      this.accepted.seen = now;
      this.candidate = null;
      return null;
    }
    if (this.candidate && this.candidate.code === code && now - this.candidate.at <= BARCODE_CONFIRM_WINDOW_MS) {
      this.accepted = { code, seen: now };
      this.candidate = null;
      return code;
    }
    this.candidate = { code, at: now };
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
