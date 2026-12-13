// React API for hands-free listening. The app calls:
//
//   const hf = useListeningSession({ onUtterance: (wav) => handleAudio(wav), onState });
//   <TalkButton ... handsFree={hf.state} handsFreeLevel={hf.level} />
//   <Button onPress={hf.toggle} />          // or, from anywhere: toggleListening()
//
// onUtterance receives exactly what TalkButton's onAudio receives (16 kHz mono WAV Blob), so the
// same handler serves both. The session (and the optional Porcupine wake word) is created on the
// first start, never on mount, so the mic is not opened until the owner taps.
import { useCallback, useEffect, useRef, useState } from 'react';

// No extension on purpose: Metro must pick the .web.ts / .native.ts file.
import { createListeningSession, isListeningSupported } from './listeningSession';
import type { ListeningSession } from './listeningCore.ts';
import type { ListeningState, RecorderError } from './types.ts';
import { loadWakeWordEngine } from './wakeWordLoader';

export interface UseListeningSessionOptions {
  onUtterance(wav: Blob): void | Promise<void>;
  onState?(state: ListeningState): void;
  onError?(code: RecorderError | 'failed', cause?: unknown): void;
  /** Use the Porcupine wake word when it is configured (docs/hands-free.md). Default true. */
  wakeWord?: boolean;
  /** Default 25 000. */
  sleepAfterMs?: number;
  /** Wake word mode: listening window after each wake / turn. Default 8 000. */
  followUpMs?: number;
}

export interface UseListeningSessionResult {
  state: ListeningState;
  /** 0..1 input level while the mic is open. */
  level: number;
  /** False on native and in browsers without getUserMedia / Web Audio. */
  supported: boolean;
  /** 'porcupine' once a wake word engine is running, else 'none'. */
  wakeWord: 'none' | 'porcupine';
  start(): Promise<void>;
  stop(): void;
  toggle(): Promise<void>;
  /** Open a listening window now (armed or asleep). */
  wakeNow(): Promise<void>;
}

/** The session of the most recently mounted hook: what toggleListening() acts on. */
let current: { toggle(): Promise<void>; stop(): void; start(): Promise<void> } | null = null;

/** Toggle the mounted hands-free session (no-op when none is mounted). */
export function toggleListening(): Promise<void> {
  return current ? current.toggle() : Promise.resolve();
}

/** Start (or wake from asleep) the mounted hands-free session, if any. */
export function resumeListening(): Promise<void> {
  return current ? current.start() : Promise.resolve();
}

/** Stop the mounted hands-free session, if any. */
export function stopListening(): void {
  current?.stop();
}

export function useListeningSession(opts: UseListeningSessionOptions): UseListeningSessionResult {
  const [state, setState] = useState<ListeningState>('off');
  const [level, setLevel] = useState(0);
  const [wakeWord, setWakeWord] = useState<'none' | 'porcupine'>('none');
  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });
  const sessionRef = useRef<ListeningSession | null>(null);
  const creating = useRef<Promise<ListeningSession> | null>(null);
  const mounted = useRef(true);
  const supported = isListeningSupported();

  const ensure = useCallback(async (): Promise<ListeningSession> => {
    if (sessionRef.current) return sessionRef.current;
    creating.current ??= (async () => {
      const o = optsRef.current;
      const wake = o.wakeWord === false ? null : (await loadWakeWordEngine()).engine;
      setWakeWord(wake ? 'porcupine' : 'none');
      const s = createListeningSession(
        {
          onUtterance: (wav) => optsRef.current.onUtterance(wav),
          onState: (st) => {
            setState(st);
            optsRef.current.onState?.(st);
          },
          onLevel: setLevel,
          onError: (code, cause) => optsRef.current.onError?.(code, cause),
          sleepAfterMs: o.sleepAfterMs,
          followUpMs: o.followUpMs,
        },
        { wake },
      );
      if (!mounted.current) s.dispose(); // unmounted while the wake word was loading
      else sessionRef.current = s;
      return s;
    })();
    return creating.current;
  }, []);

  const start = useCallback(async () => {
    if (!supported) return;
    await (await ensure()).start();
  }, [ensure, supported]);
  const stop = useCallback(() => sessionRef.current?.stop(), []);
  const toggle = useCallback(async () => {
    if (!supported) return;
    await (await ensure()).toggle();
  }, [ensure, supported]);
  const wakeNow = useCallback(async () => {
    await sessionRef.current?.wakeNow();
  }, []);

  useEffect(() => {
    const me = { toggle, stop, start };
    current = me;
    return () => {
      if (current === me) current = null;
    };
  }, [toggle, stop, start]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sessionRef.current?.dispose();
      sessionRef.current = null;
      creating.current = null;
    };
  }, []);

  return { state, level, supported, wakeWord, start, stop, toggle, wakeNow };
}
