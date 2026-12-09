// New-order alert, web: a short double beep with Web Audio (moved unchanged from app/owner/orders.tsx).
// Metro loads beep.native.ts on Android / iOS.
import { Platform } from 'react-native';

/** Short double beep. Web Audio only; silently does nothing elsewhere or when blocked. */
export function beep() {
  if (Platform.OS !== 'web') return;
  try {
    const Ctx =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [0, 0.22].forEach((at) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.2, ctx.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + at);
      osc.stop(ctx.currentTime + at + 0.2);
    });
    setTimeout(() => void ctx.close(), 800);
  } catch {
    // autoplay policy or no audio device: ignore
  }
}
