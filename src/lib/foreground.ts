// Web (and tsc / Vitest): no-op. The web build already listens to window focus and
// document visibility in realtime.ts. Metro loads foreground.native.ts on Android / iOS.
export function onAppForeground(_cb: () => void): () => void {
  return () => {};
}
