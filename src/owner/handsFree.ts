// Hands-free listening for the owner (round 4 integration): state shared by the phone dock, the
// desktop dock and Settings, plus the safety rules. No React here; the session itself
// (src/voice/useListeningSession) is mounted once by <HandsFreeHost/> in the owner layout.
//
// Safety rules (docs/hands-free.md, "In the owner app"):
//   - off when the tab is hidden, on sign-out and when the shop changes;
//   - off after 3 hands-free utterances in a row that ended in an error (it says why);
//   - while a close is counting down (or being written) hands-free utterances are DROPPED, not sent:
//     the bill being closed is still the active bill, so "2 Parle-G" would land on it. Listening
//     goes on, so "UPI vandhachu" / "cash" after the countdown still works hands-free. Hold-to-talk
//     is a deliberate act and is never dropped.
//   - scan-fix: suspended while the "Scan item" camera sheet is open (scanPausePlan), and resumed
//     when it closes; an utterance that still arrives then is dropped.
import { create } from 'zustand';

import type { MsgKey } from '@/lib/i18n.ts';
import type { ListeningState } from '@/voice/types.ts';

import type { ClosePhase } from './closeFlow.ts';

export const MAX_ERROR_STREAK = 3;
export const AUTOSTART_KEY = 'annachikadai.handsfree.autostart';

export interface HandsFreeControls {
  start(): Promise<void>;
  stop(): void;
  toggle(): Promise<void>;
}

export interface HandsFreeStoreState {
  state: ListeningState;
  level: number;
  /** A wake word engine is running ("Say 'Hey Annachi'"); never mentioned otherwise. */
  wakeWord: boolean;
  supported: boolean;
  /** Consecutive hands-free utterances that ended in an error. */
  errorStreak: number;
  /** The owner switched it off: the counter does not auto-start it again until a reload. */
  userStopped: boolean;
  controls: HandsFreeControls | null;
}

export const useHandsFree = create<HandsFreeStoreState>(() => ({
  state: 'off',
  level: 0,
  wakeWord: false,
  supported: false,
  errorStreak: 0,
  userStopped: false,
  controls: null,
}));

export const isHandsFreeOn = (s: ListeningState): boolean => s !== 'off';

/** The dock's toggle: on -> off (remembered as the owner's choice), off -> on. */
export async function toggleHandsFree(): Promise<void> {
  const { controls, state } = useHandsFree.getState();
  if (!controls) return;
  if (isHandsFreeOn(state)) {
    useHandsFree.setState({ userStopped: true });
    controls.stop();
    return;
  }
  useHandsFree.setState({ userStopped: false, errorStreak: 0 });
  await controls.start();
}

/** Safety stop (tab hidden, sign-out, shop switch, errors). */
export function stopHandsFree(): void {
  const { controls, state } = useHandsFree.getState();
  if (controls && isHandsFreeOn(state)) controls.stop();
  useHandsFree.setState({ errorStreak: 0 });
}

/** While a close counts down or is being written, a hands-free utterance is not sent. Scan-fix:
 *  nor while the "Scan item" camera sheet is open (only the sheet's own talk control sends audio). */
export function dropHandsFreeUtterance(phase: ClosePhase | null, scanOpen = false): boolean {
  return scanOpen || phase === 'countdown' || phase === 'closing';
}

/**
 * Scan-fix: hands-free is suspended while the camera sheet is open and comes back when it closes,
 * unless the owner switched it off meanwhile. `pausedByScan`: it was on when the sheet opened.
 */
export function scanPausePlan(a: { scanOpen: boolean; on: boolean; pausedByScan: boolean; userStopped: boolean }): 'pause' | 'resume' | null {
  if (a.scanOpen) return a.on ? 'pause' : null;
  return a.pausedByScan && !a.on && !a.userStopped ? 'resume' : null;
}

/** Counts one finished hands-free utterance. True when hands-free must now switch off. */
export function countHandsFreeResult(ok: boolean): boolean {
  const streak = ok ? 0 : useHandsFree.getState().errorStreak + 1;
  useHandsFree.setState({ errorStreak: streak });
  return streak >= MAX_ERROR_STREAK;
}

/** Settings: "Start hands-free when I open the counter" (default off, this device only). */
export function loadAutoStart(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(AUTOSTART_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveAutoStart(on: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (on) localStorage.setItem(AUTOSTART_KEY, '1');
    else localStorage.removeItem(AUTOSTART_KEY);
  } catch {
    // private mode: the switch just does not stick
  }
}

export const useAutoStart = create<{ on: boolean; set(on: boolean): void }>((set) => ({
  on: loadAutoStart(),
  set(on) {
    saveAutoStart(on);
    set({ on });
  },
}));

/** The counter opened: start hands-free if the owner asked for it and has not switched it off. */
export async function maybeAutoStart(): Promise<void> {
  const s = useHandsFree.getState();
  if (
    !useAutoStart.getState().on ||
    s.userStopped ||
    !s.supported ||
    !s.controls ||
    isHandsFreeOn(s.state)
  )
    return;
  await s.controls.start();
}

const STATE_KEY: Record<Exclude<ListeningState, 'off'>, MsgKey> = {
  armed: 'hf.state.armed',
  listening: 'hf.state.listening',
  hearing: 'hf.state.hearing',
  sending: 'hf.state.sending',
  speaking: 'hf.state.speaking',
  asleep: 'hf.state.asleep',
};

/** The dock's always-visible state line (i18n key), or null when hands-free is off. */
export function handsFreeStatus(
  state: ListeningState,
  closing: boolean,
  wakeWord: boolean,
): MsgKey | null {
  if (state === 'off') return null;
  if (closing) return 'hf.closing';
  // "Say 'Hey Annachi'" only when a wake word engine is really running.
  if (state === 'armed' && !wakeWord) return 'hf.state.listening';
  return STATE_KEY[state];
}
