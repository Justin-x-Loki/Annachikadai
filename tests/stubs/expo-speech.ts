// Unit-test stand-in for expo-speech. The real module loads Expo's native runtime, which does not
// exist under Node; src/voice/tts.ts re-exports tts.native.ts, so every test that touches speech
// would otherwise fail to load. Nothing here speaks.
export interface Voice {
  identifier: string;
  name: string;
  language: string;
  quality?: string;
}

export async function getAvailableVoicesAsync(): Promise<Voice[]> {
  return [];
}

export function speak(_text: string, options?: { onDone?: () => void }): void {
  options?.onDone?.();
}

export async function stop(): Promise<void> {}

export async function isSpeakingAsync(): Promise<boolean> {
  return false;
}

export const maxSpeechInputLength = 4000;
