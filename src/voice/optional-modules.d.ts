// The Porcupine Web packages are NOT dependencies: the wake word adapter imports them dynamically
// and only if they were installed (docs/hands-free.md). These shorthand declarations let the
// guarded `import()` type-check whether or not the packages are present.
declare module '@picovoice/porcupine-web';
declare module '@picovoice/web-voice-processor';
