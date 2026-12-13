// Easy setup (finale): a skippable 4-step guided explanation shown once after the first-run
// language screen, and again from Settings ("Run setup again"). Only step 1 saves anything (shop
// name / UPI ID through the same saveShopSettings call Settings uses); it never sends voice commands.
// The "done" flag lives on this device only (localStorage, keyed by shop id).
import { create } from 'zustand';

export const SETUP_STEPS = 4;
export const SETUP_DONE_KEY = 'annachikadai.setup.done';

function store(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function isSetupDone(shopId: string | null): boolean {
  if (!shopId) return true;
  try {
    return store()?.getItem(`${SETUP_DONE_KEY}:${shopId}`) === '1';
  } catch {
    return true;
  }
}

function markSetupDone(shopId: string | null): void {
  if (!shopId) return;
  try {
    store()?.setItem(`${SETUP_DONE_KEY}:${shopId}`, '1');
  } catch {
    /* private mode: the flow just is not marked done */
  }
}

/** Pure step logic: 0-based step, "1/4" label, next / back / skip. */
export interface SetupStepState {
  step: number;
  finished: boolean;
}
export const SETUP_START: SetupStepState = { step: 0, finished: false };

export function setupNext(s: SetupStepState): SetupStepState {
  if (s.finished) return s;
  return s.step + 1 >= SETUP_STEPS ? { step: s.step, finished: true } : { step: s.step + 1, finished: false };
}
export function setupBack(s: SetupStepState): SetupStepState {
  return s.finished || s.step === 0 ? s : { step: s.step - 1, finished: false };
}
export function setupSkip(s: SetupStepState): SetupStepState {
  return { step: s.step, finished: true };
}
export function setupProgress(s: SetupStepState): string {
  return `${Math.min(s.step, SETUP_STEPS - 1) + 1}/${SETUP_STEPS}`;
}

interface SetupFlowState extends SetupStepState {
  /** The flow is on screen. */
  open: boolean;
  shopId: string | null;
  /** Opens at step 1 (Settings, or right after the language screen). */
  start(shopId: string | null): void;
  /** After the language screen: opens only when this device has not finished it yet. */
  startIfNew(shopId: string | null): void;
  next(): void;
  back(): void;
  /** Skip from any step, or the final buttons: closes and remembers it on this device. */
  finish(): void;
}

export const useSetupFlow = create<SetupFlowState>((set, get) => ({
  ...SETUP_START,
  open: false,
  shopId: null,
  start(shopId) {
    set({ ...SETUP_START, open: true, shopId });
  },
  startIfNew(shopId) {
    if (!isSetupDone(shopId)) get().start(shopId);
  },
  next() {
    const n = setupNext(get());
    if (n.finished) get().finish();
    else set(n);
  },
  back() {
    set(setupBack(get()));
  },
  finish() {
    markSetupDone(get().shopId);
    set({ ...setupSkip(get()), open: false });
  },
}));
