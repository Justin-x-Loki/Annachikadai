// New-order alert, native: plays assets/beep.wav (the same 880 Hz double beep the web build
// synthesises) with expo-audio. One player, created on first use and reused; failures are silent.
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';

let player: AudioPlayer | null = null;

export function beep(): void {
  try {
    player ??= createAudioPlayer(require('../../assets/beep.wav'));
    const p = player;
    void p
      .seekTo(0)
      .then(() => p.play())
      .catch(() => {});
  } catch {
    // no audio output or the asset failed to load: ignore, the list still highlights the order
  }
}
