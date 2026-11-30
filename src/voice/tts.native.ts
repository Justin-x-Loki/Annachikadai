// Native stub: Android is post-MVP. Same exports as tts.web.ts.
import type { Tts } from './types.ts';
import { NotImplemented } from './recorderShared.ts';

export { NotImplemented };

export function createTts(): Tts {
  throw new NotImplemented('Tts');
}
