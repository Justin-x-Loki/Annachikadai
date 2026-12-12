// Speech preferences (owner and customer), saved on this device only (localStorage):
// - "No talkback": the app never speaks; replies still show on screen.
// - "Stop button": show the floating Stop speaking button while the app talks.
// Imported by the owner and customer layouts (through StopSpeakingButton), so the saved
// "No talkback" choice is applied before the first reply is spoken.
import { create } from 'zustand';

import { setSpeechMuted } from './voiceActivity';

const STOP_BUTTON_KEY = 'annachikadai.stopSpeakButton';
const NO_TALKBACK_KEY = 'annachikadai.noTalkback';

function read(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // private mode: the switch just does not stick
  }
}

/** Stop speaking button: on unless the owner switched it off. */
export const useStopSpeakingPref = create<{ on: boolean; set(on: boolean): void }>((set) => ({
  on: read(STOP_BUTTON_KEY) !== '0',
  set(on) {
    write(STOP_BUTTON_KEY, on ? null : '0');
    set({ on });
  },
}));

/** No talkback: off unless the owner switched it on. */
export const useNoTalkback = create<{ on: boolean; set(on: boolean): void }>((set) => ({
  on: read(NO_TALKBACK_KEY) === '1',
  set(on) {
    write(NO_TALKBACK_KEY, on ? '1' : null);
    setSpeechMuted(on);
    set({ on });
  },
}));

setSpeechMuted(useNoTalkback.getState().on);
