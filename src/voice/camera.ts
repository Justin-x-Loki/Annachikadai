// Platform resolution: Metro picks camera.web.ts on web and camera.native.ts on native.
// This file exists so `tsc` can resolve `./camera`; its types match the web file's.
export * from './camera.native.ts';
