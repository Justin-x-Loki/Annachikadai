import { afterEach, describe, expect, it, vi } from 'vitest';

import { createNoopWakeWord, picovoiceAccessKey } from '../wakeWord';
import { loadWakeWordEngine } from '../wakeWordLoader';
import {
  getVoiceActivity,
  onVoiceActivity,
  isSpeechMuted,
  registerSpeechStopper,
  resetVoiceActivity,
  setManualCapture,
  setSpeechMuted,
  stopAllSpeech,
  ttsStarted,
} from '../voiceActivity';

afterEach(() => {
  resetVoiceActivity();
  vi.useRealTimers();
});

describe('voice activity signal', () => {
  it('tracks overlapping TTS playbacks and the talk-button hold', () => {
    const seen: boolean[] = [];
    const off = onVoiceActivity((s) => seen.push(s.ttsSpeaking));
    const a = ttsStarted();
    const b = ttsStarted();
    a();
    a(); // idempotent
    expect(getVoiceActivity().ttsSpeaking).toBe(true);
    b();
    expect(getVoiceActivity().ttsSpeaking).toBe(false);
    setManualCapture(true);
    expect(getVoiceActivity().manualCapture).toBe(true);
    off();
    expect(seen).toEqual([true, true, true, false, false]);
  });

  it('a playback whose end is never reported expires', () => {
    vi.useFakeTimers();
    ttsStarted(1000);
    vi.advanceTimersByTime(1001);
    expect(getVoiceActivity().ttsSpeaking).toBe(false);
  });
});

describe('wake word defaults', () => {
  it('no-op engine is inactive; no key -> no engine', async () => {
    expect(createNoopWakeWord().active).toBe(false);
    expect(picovoiceAccessKey()).toBe('');
    expect(await loadWakeWordEngine()).toEqual({ engine: null, status: 'not_configured' });
  });
});

describe('stop speaking', () => {
  it('cancels every registered voice, even when one throws, and skips unregistered ones', () => {
    const a = vi.fn();
    const bad = vi.fn(() => {
      throw new Error('boom');
    });
    const gone = vi.fn();
    const offA = registerSpeechStopper(a);
    const offBad = registerSpeechStopper(bad);
    registerSpeechStopper(gone)();
    stopAllSpeech();
    expect(a).toHaveBeenCalledTimes(1);
    expect(bad).toHaveBeenCalledTimes(1);
    expect(gone).not.toHaveBeenCalled();
    offA();
    offBad();
  });
});

describe('no talkback', () => {
  it('turning it on cuts off current speech; turning it off does not', () => {
    const cancel = vi.fn();
    const off = registerSpeechStopper(cancel);
    setSpeechMuted(true);
    expect(isSpeechMuted()).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    setSpeechMuted(false);
    expect(isSpeechMuted()).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(1);
    off();
  });
});
