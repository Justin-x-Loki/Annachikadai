// Tap vs hold on the talk button (owner dock: a quick tap toggles hands-free, a hold records).

/** With TalkButton's `onTap`: a pointer press released sooner than this is a tap, not speech. */
export const TAP_MS = 300;

/** True when a press that went down at `downAt` and came up at `upAt` counts as a tap. */
export function isTap(downAt: number | null, upAt: number, tapMs = TAP_MS): boolean {
  return downAt !== null && upAt - downAt >= 0 && upAt - downAt < tapMs;
}
