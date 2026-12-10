// Native: hands-free listening is web-only for now. Same exports as listeningSession.web.ts; the
// session stays 'off' and never touches a microphone, so imports resolve and calls are harmless.
import type { FrameSource, ListeningOptions, ListeningSession } from './listeningCore.ts';
import type { ListeningState } from './types.ts';
import type { WakeWordEngine } from './wakeWord.ts';

export type { ListeningSession, ListeningOptions };

export function isListeningSupported(): boolean {
  return false;
}

export function createListeningSession(
  _opts: ListeningOptions,
  _extra: { wake?: WakeWordEngine | null; source?: FrameSource } = {},
): ListeningSession {
  const state: ListeningState = 'off';
  return {
    state,
    start: async () => {},
    stop: () => {},
    toggle: async () => {},
    wakeNow: async () => {},
    subscribe: () => () => {},
    dispose: () => {},
  };
}
