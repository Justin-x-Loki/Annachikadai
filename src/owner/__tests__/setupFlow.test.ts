import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isSetupDone,
  SETUP_DONE_KEY,
  SETUP_START,
  setupBack,
  setupNext,
  setupProgress,
  setupSkip,
  useSetupFlow,
} from '../setupFlow.ts';

let data: Record<string, string> = {};
vi.stubGlobal('localStorage', {
  getItem: (k: string) => data[k] ?? null,
  setItem: (k: string, v: string) => void (data[k] = v),
  removeItem: (k: string) => void delete data[k],
});

beforeEach(() => {
  data = {};
  useSetupFlow.setState({ ...SETUP_START, open: false, shopId: null });
});

describe('setup step state', () => {
  it('walks 1/4 → 4/4, then finishes', () => {
    let s = SETUP_START;
    expect(setupProgress(s)).toBe('1/4');
    s = setupNext(s);
    s = setupNext(s);
    s = setupNext(s);
    expect(setupProgress(s)).toBe('4/4');
    expect(s.finished).toBe(false);
    s = setupNext(s);
    expect(s.finished).toBe(true);
    expect(setupProgress(s)).toBe('4/4');
  });
  it('back stops at step 1; skip finishes from any step', () => {
    expect(setupBack(SETUP_START)).toEqual(SETUP_START);
    expect(setupBack({ step: 2, finished: false }).step).toBe(1);
    expect(setupSkip({ step: 1, finished: false })).toEqual({ step: 1, finished: true });
  });
});

describe('useSetupFlow', () => {
  it('opens after the language screen only until done on this device', () => {
    useSetupFlow.getState().startIfNew('shop-1');
    expect(useSetupFlow.getState().open).toBe(true);
    useSetupFlow.getState().next();
    expect(useSetupFlow.getState().step).toBe(1);
    useSetupFlow.getState().finish();
    expect(useSetupFlow.getState().open).toBe(false);
    expect(data[`${SETUP_DONE_KEY}:shop-1`]).toBe('1');
    expect(isSetupDone('shop-1')).toBe(true);
    useSetupFlow.getState().startIfNew('shop-1');
    expect(useSetupFlow.getState().open).toBe(false);
    expect(isSetupDone('shop-2')).toBe(false);
  });
  it('Run setup again opens at step 1 even when done; the last Next closes it', () => {
    data[`${SETUP_DONE_KEY}:shop-1`] = '1';
    useSetupFlow.getState().start('shop-1');
    expect(useSetupFlow.getState()).toMatchObject({ open: true, step: 0 });
    for (let i = 0; i < 4; i++) useSetupFlow.getState().next();
    expect(useSetupFlow.getState().open).toBe(false);
  });
});
