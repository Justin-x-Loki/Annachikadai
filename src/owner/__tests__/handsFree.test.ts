import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTOSTART_KEY,
  countHandsFreeResult,
  dropHandsFreeUtterance,
  handsFreeStatus,
  loadAutoStart,
  MAX_ERROR_STREAK,
  maybeAutoStart,
  saveAutoStart,
  stopHandsFree,
  toggleHandsFree,
  useAutoStart,
  useHandsFree,
} from '../handsFree.ts';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

function controls() {
  return { start: vi.fn(async () => useHandsFree.setState({ state: 'listening' })), stop: vi.fn(() => useHandsFree.setState({ state: 'off' })), toggle: vi.fn(async () => {}) };
}

beforeEach(() => {
  store.clear();
  useHandsFree.setState({ state: 'off', level: 0, wakeWord: false, supported: true, errorStreak: 0, userStopped: false, controls: null });
  useAutoStart.setState({ on: false });
});

describe('hands-free toggle', () => {
  it('tap once starts, tap again stops and remembers that the owner stopped it', async () => {
    const c = controls();
    useHandsFree.setState({ controls: c });
    await toggleHandsFree();
    expect(c.start).toHaveBeenCalled();
    expect(useHandsFree.getState().state).toBe('listening');
    await toggleHandsFree();
    expect(c.stop).toHaveBeenCalled();
    expect(useHandsFree.getState().userStopped).toBe(true);
  });

  it('safety stop only acts when on, and resets the error streak', () => {
    const c = controls();
    useHandsFree.setState({ controls: c, errorStreak: 2 });
    stopHandsFree();
    expect(c.stop).not.toHaveBeenCalled();
    useHandsFree.setState({ state: 'asleep' });
    stopHandsFree();
    expect(c.stop).toHaveBeenCalled();
    expect(useHandsFree.getState().errorStreak).toBe(0);
  });
});

describe('safety rules', () => {
  it(`switches off after ${MAX_ERROR_STREAK} failed utterances in a row; a success resets`, () => {
    expect(countHandsFreeResult(false)).toBe(false);
    expect(countHandsFreeResult(false)).toBe(false);
    expect(countHandsFreeResult(true)).toBe(false);
    expect(countHandsFreeResult(false)).toBe(false);
    expect(countHandsFreeResult(false)).toBe(false);
    expect(countHandsFreeResult(false)).toBe(true);
  });

  it('drops hands-free speech only while a close counts down or is being written', () => {
    expect(dropHandsFreeUtterance('countdown')).toBe(true);
    expect(dropHandsFreeUtterance('closing')).toBe(true);
    for (const p of [null, 'review', 'closed', 'paid'] as const) expect(dropHandsFreeUtterance(p)).toBe(false);
  });

  it('status line: wake word prompt only with a real engine; closing notice wins', () => {
    expect(handsFreeStatus('off', false, false)).toBeNull();
    expect(handsFreeStatus('armed', false, true)).toBe('hf.state.armed');
    expect(handsFreeStatus('armed', false, false)).toBe('hf.state.listening');
    expect(handsFreeStatus('asleep', false, false)).toBe('hf.state.asleep');
    expect(handsFreeStatus('hearing', true, false)).toBe('hf.closing');
  });
});

describe('Start hands-free when I open the counter', () => {
  it('is off by default and stored on this device', () => {
    expect(loadAutoStart()).toBe(false);
    saveAutoStart(true);
    expect(store.get(AUTOSTART_KEY)).toBe('1');
    expect(loadAutoStart()).toBe(true);
    saveAutoStart(false);
    expect(store.has(AUTOSTART_KEY)).toBe(false);
  });

  it('starts only when on, supported, mounted, not already on and not stopped by the owner', async () => {
    const c = controls();
    useHandsFree.setState({ controls: c });
    await maybeAutoStart();
    expect(c.start).not.toHaveBeenCalled();
    useAutoStart.getState().set(true);
    useHandsFree.setState({ userStopped: true });
    await maybeAutoStart();
    expect(c.start).not.toHaveBeenCalled();
    useHandsFree.setState({ userStopped: false });
    await maybeAutoStart();
    expect(c.start).toHaveBeenCalledTimes(1);
    await maybeAutoStart();
    expect(c.start).toHaveBeenCalledTimes(1);
  });
});
