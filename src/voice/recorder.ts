// Platform resolution: Metro picks recorder.web.ts on web and recorder.native.ts on native
// (platform extensions win over this file). This file exists so `tsc` can resolve
// `@/voice/recorder`; its types are identical to the web file's.
export * from './recorder.native.ts';
