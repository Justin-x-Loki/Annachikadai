// Platform resolution: Metro picks listeningSession.web.ts on web and listeningSession.native.ts on
// native. This file exists so `tsc` can resolve `./listeningSession`; its types match the web file's.
export * from './listeningSession.native.ts';
