// Shared by recorder.web.ts and recorder.native.ts (platform-neutral).
import type { Recorder, RecorderError } from './types.ts';

/** Thrown by start()/stop(); `code` is the contract's RecorderError. */
export class RecorderException extends Error {
  readonly code: RecorderError;
  constructor(code: RecorderError, cause?: unknown) {
    super(code);
    this.name = 'RecorderException';
    this.code = code;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** Recorder plus a hook for the 15 s auto-stop (the audio is still returned by stop()). */
export interface WebRecorder extends Recorder {
  /** Fires when the recording hit maxDurationMs and capture stopped itself. */
  onAutoStop(cb: () => void): () => void;
  /** Release the mic immediately (also cancels any recording). */
  dispose(): void;
}

/** Thrown by the native stubs: Android/iOS voice is post-MVP. */
export class NotImplemented extends Error {
  constructor(what: string) {
    super(`${what} is not implemented on native (web only for the MVP)`);
    this.name = 'NotImplemented';
  }
}

/** Native only: `cause` of a 'permission_denied' RecorderException. */
export interface PermissionDeniedCause {
  /** false once the user chose "Don't allow" for good: only the system Settings can fix it. */
  canAskAgain: boolean;
}

/** True when start() failed because microphone permission is permanently denied (native). */
export function isPermanentlyDenied(e: unknown): boolean {
  return (
    e instanceof RecorderException &&
    e.code === 'permission_denied' &&
    (e.cause as Partial<PermissionDeniedCause> | undefined)?.canAskAgain === false
  );
}
