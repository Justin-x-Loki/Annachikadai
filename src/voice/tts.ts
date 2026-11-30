// Platform resolution: Metro picks tts.web.ts on web and tts.native.ts on native.
// This file exists so `tsc` can resolve `@/voice/tts`.
export * from './tts.native.ts';
