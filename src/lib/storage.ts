// Platform resolution: Metro picks storage.web.ts on web and storage.native.ts on Android / iOS.
// This file exists so `tsc` and Vitest (Node) can resolve `@/lib/storage`; both get the web version.
export * from './storage.web.ts';
