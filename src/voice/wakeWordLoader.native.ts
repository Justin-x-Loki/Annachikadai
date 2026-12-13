// Native: no wake word engine yet (web only for the finale).
import type { WakeWordEngine } from './wakeWord.ts';

export type WakeWordStatus = 'not_configured' | 'missing_files' | 'missing_package' | 'failed' | 'ready';

export async function loadWakeWordEngine(): Promise<{ engine: WakeWordEngine | null; status: WakeWordStatus }> {
  return { engine: null, status: 'not_configured' };
}
