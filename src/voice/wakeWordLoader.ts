// Platform resolution: Metro picks wakeWordLoader.web.ts on web and wakeWordLoader.native.ts on native.
// This file exists so `tsc` can resolve `./wakeWordLoader`.
export * from './wakeWordLoader.native.ts';
