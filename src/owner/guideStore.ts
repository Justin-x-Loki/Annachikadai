// First-run guide on the counter (finale): three steps that tick themselves on this device —
// a bill line added, a bill closed, a payment recorded. Stored in localStorage keyed by shop id.
// `watchGuide` only listens to the bill store and the close sheet; it never changes what they do.
import { create } from 'zustand';

import { useBillStore } from './billStore.ts';
import { useCloseFlow } from './closeFlow.ts';

export type GuideStep = 'billed' | 'closed' | 'paid';
export const GUIDE_STEPS: readonly GuideStep[] = ['billed', 'closed', 'paid'];
export const GUIDE_KEY = 'annachikadai.guide';

interface Saved {
  billed?: boolean;
  closed?: boolean;
  paid?: boolean;
  /** Dismissed, or "You're set" already seen: never shown again on this device. */
  hidden?: boolean;
}

function store(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}
function readSaved(shopId: string): Saved {
  try {
    const raw = store()?.getItem(`${GUIDE_KEY}:${shopId}`);
    return raw ? (JSON.parse(raw) as Saved) : {};
  } catch {
    return {};
  }
}
function writeSaved(shopId: string, s: Saved): void {
  try {
    store()?.setItem(`${GUIDE_KEY}:${shopId}`, JSON.stringify(s));
  } catch {
    /* private mode: ticks last for this session only */
  }
}

export interface GuideState {
  shopId: string | null;
  done: Record<GuideStep, boolean>;
  hidden: boolean;
  load(shopId: string | null): void;
  mark(step: GuideStep): void;
  /** Close the card for good on this device. */
  dismiss(): void;
}

const NONE: Record<GuideStep, boolean> = { billed: false, closed: false, paid: false };

export const allDone = (done: Record<GuideStep, boolean>) => GUIDE_STEPS.every((k) => done[k]);
/** The first step not ticked yet, or null when all are. */
export const currentStep = (done: Record<GuideStep, boolean>): GuideStep | null =>
  GUIDE_STEPS.find((k) => !done[k]) ?? null;

export const useGuide = create<GuideState>((set, get) => ({
  shopId: null,
  done: NONE,
  hidden: true,
  load(shopId) {
    if (!shopId) return set({ shopId: null, done: NONE, hidden: true });
    if (shopId === get().shopId) return;
    const s = readSaved(shopId);
    const done = { billed: !!s.billed, closed: !!s.closed, paid: !!s.paid };
    // All ticked in an earlier visit: "You're set" was shown then, so stay hidden.
    set({ shopId, done, hidden: !!s.hidden || allDone(done) });
  },
  mark(step) {
    const { shopId, done, hidden } = get();
    if (!shopId || done[step]) return;
    const next = { ...done, [step]: true };
    writeSaved(shopId, { ...next, hidden: hidden || undefined });
    set({ done: next });
  },
  dismiss() {
    const { shopId, done } = get();
    if (shopId) writeSaved(shopId, { ...done, hidden: true });
    set({ hidden: true });
  },
}));

const lineCount = (bills: Record<string, { lines: unknown[] } | undefined>) =>
  Object.values(bills).reduce((n, b) => n + (b?.lines.length ?? 0), 0);

/**
 * Ticks the guide from the existing stores. Returns the unsubscribe. A bill line counts when the
 * lines grow through an edit (history grows by one); restoring saved bills does not count.
 */
export function watchGuide(): () => void {
  const offBills = useBillStore.subscribe((s, prev) => {
    if (lineCount(s.bills) <= lineCount(prev.bills)) return;
    const restored = prev.history.length === 0 && s.history.length > 1;
    if (!restored) useGuide.getState().mark('billed');
  });
  const offClose = useCloseFlow.subscribe((s, prev) => {
    if (s.phase === prev.phase) return;
    if (s.phase === 'closed' || s.phase === 'paid') useGuide.getState().mark('closed');
    if (s.phase === 'paid') useGuide.getState().mark('paid');
  });
  return () => {
    offBills();
    offClose();
  };
}
