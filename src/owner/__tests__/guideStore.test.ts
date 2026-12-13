import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useBillStore } from '../billStore.ts';
import { useCloseFlow } from '../closeFlow.ts';
import { allDone, currentStep, GUIDE_KEY, useGuide, watchGuide } from '../guideStore.ts';

vi.mock('@/lib/db.ts', () => ({ closeBill: vi.fn(), pickupOrder: vi.fn() }));


let data: Record<string, string> = {};
vi.stubGlobal('localStorage', {
  getItem: (k: string) => data[k] ?? null,
  setItem: (k: string, v: string) => void (data[k] = v),
  removeItem: (k: string) => void delete data[k],
});

const fresh = () => useGuide.setState({ shopId: null, done: { billed: false, closed: false, paid: false }, hidden: true });

beforeEach(() => {
  data = {};
  fresh();
});

describe('guide store', () => {
  it('ticks steps in any order and keeps them per shop', () => {
    useGuide.getState().load('shop-1');
    expect(useGuide.getState().hidden).toBe(false);
    expect(currentStep(useGuide.getState().done)).toBe('billed');
    useGuide.getState().mark('closed');
    expect(currentStep(useGuide.getState().done)).toBe('billed');
    useGuide.getState().mark('billed');
    expect(currentStep(useGuide.getState().done)).toBe('paid');
    expect(JSON.parse(data[`${GUIDE_KEY}:shop-1`])).toMatchObject({ billed: true, closed: true });

    fresh(); // another visit
    useGuide.getState().load('shop-1');
    expect(useGuide.getState().done).toEqual({ billed: true, closed: true, paid: false });
    fresh();
    useGuide.getState().load('shop-2');
    expect(useGuide.getState().done.billed).toBe(false);
  });

  it('shows "You\'re set" in the session the last step is done, then stays hidden', () => {
    useGuide.getState().load('shop-1');
    for (const k of ['billed', 'closed', 'paid'] as const) useGuide.getState().mark(k);
    expect(allDone(useGuide.getState().done)).toBe(true);
    expect(useGuide.getState().hidden).toBe(false);
    fresh();
    useGuide.getState().load('shop-1');
    expect(useGuide.getState().hidden).toBe(true);
  });

  it('dismiss hides it for good on this device', () => {
    useGuide.getState().load('shop-1');
    useGuide.getState().dismiss();
    expect(useGuide.getState().hidden).toBe(true);
    useGuide.getState().mark('billed');
    fresh();
    useGuide.getState().load('shop-1');
    expect(useGuide.getState().hidden).toBe(true);
  });

  it('does nothing without a shop', () => {
    useGuide.getState().load(null);
    useGuide.getState().mark('billed');
    expect(useGuide.getState().done.billed).toBe(false);
    expect(Object.keys(data)).toHaveLength(0);
  });
});

describe('watchGuide', () => {
  it('ticks from bill edits, the close sheet and payments without changing them', () => {
    useGuide.getState().load('shop-1');
    const off = watchGuide();
    const line = { lines: [{}] } as never;
    const empty = useBillStore.getState();
    // Restoring saved bills (several undo steps at once) does not count.
    useBillStore.setState({ bills: { 1: line } as never, history: [empty, empty] as never });
    expect(useGuide.getState().done.billed).toBe(false);
    useBillStore.setState({ bills: {} as never, history: [] });
    useBillStore.setState({ bills: { 1: line } as never, history: [empty] as never });
    expect(useGuide.getState().done.billed).toBe(true);

    useCloseFlow.setState({ phase: 'review' });
    expect(useGuide.getState().done.closed).toBe(false);
    useCloseFlow.setState({ phase: 'closed' });
    expect(useGuide.getState().done.closed).toBe(true);
    useCloseFlow.setState({ phase: 'paid' });
    expect(useGuide.getState().done.paid).toBe(true);
    off();
    useBillStore.setState({ bills: {} as never, history: [] });
    useCloseFlow.setState({ phase: null });
  });
});
