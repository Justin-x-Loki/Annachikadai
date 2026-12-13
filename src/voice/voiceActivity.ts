// Process-wide "is the app itself making sound / is the owner holding the talk button" signal.
// The hands-free listening session subscribes to it so it never captures the app's own speech
// (tts.web.ts / browserTts.ts report playback) and never double-sends what hold-to-talk records
// (TalkButton reports the hold). Platform-neutral, no DOM.

export interface VoiceActivityState {
  /** Text-to-speech audio is playing right now. */
  ttsSpeaking: boolean;
  /** The talk button (or space bar) is held: hold-to-talk owns the microphone. */
  manualCapture: boolean;
}

type Listener = (s: VoiceActivityState) => void;

/** A TTS token auto-expires after this long in case the browser never reports the end. */
export const MAX_TTS_ACTIVITY_MS = 120_000;

const speaking = new Set<number>();
let nextToken = 1;
let manual = false;
const listeners = new Set<Listener>();

function snapshot(): VoiceActivityState {
  return { ttsSpeaking: speaking.size > 0, manualCapture: manual };
}

function emit(): void {
  const s = snapshot();
  listeners.forEach((cb) => cb(s));
}

/** Call when speech audio actually starts playing. Returns the (idempotent) end function. */
export function ttsStarted(maxMs: number = MAX_TTS_ACTIVITY_MS): () => void {
  const token = nextToken++;
  speaking.add(token);
  emit();
  let done = false;
  const timer = setTimeout(() => end(), maxMs);
  function end(): void {
    if (done) return;
    done = true;
    clearTimeout(timer);
    speaking.delete(token);
    emit();
  }
  return end;
}

export function setManualCapture(on: boolean): void {
  if (manual === on) return;
  manual = on;
  emit();
}

export function getVoiceActivity(): VoiceActivityState {
  return snapshot();
}

export function onVoiceActivity(cb: Listener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

const stoppers = new Set<() => void>();

/** Each TTS voice registers its cancel here, so one "Stop speaking" tap can cut off whatever the
 *  app is saying (voice replies, the briefing, UI lines) without switching speech off. */
export function registerSpeechStopper(fn: () => void): () => void {
  stoppers.add(fn);
  return () => {
    stoppers.delete(fn);
  };
}

/** Cuts off everything being spoken right now. The next reply speaks as usual. */
export function stopAllSpeech(): void {
  stoppers.forEach((fn) => {
    try {
      fn();
    } catch {
      /* one voice failing to stop must not keep the others talking */
    }
  });
}

let muted = false;

/** "No talkback": while on, the app says nothing (replies still show on screen). Turning it on
 *  also cuts off whatever is being said now. */
export function setSpeechMuted(on: boolean): void {
  muted = on;
  if (on) stopAllSpeech();
}

export function isSpeechMuted(): boolean {
  return muted;
}

/** Tests only. */
export function resetVoiceActivity(): void {
  speaking.clear();
  manual = false;
  muted = false;
  emit();
}
