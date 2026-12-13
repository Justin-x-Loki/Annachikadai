# Hands-free listening

The owner taps once and then just talks. Hold-to-talk and the typed box keep working exactly as
before; hands-free is an extra mode on top of them (web only for now).

## How it works

```
mic ─> AudioWorklet (20 ms frames, energy + zero-crossing rate on the audio thread)
    ─> VAD state machine (src/voice/vad.ts, pure TypeScript, unit-tested)
    ─> utterance (300 ms pre-roll, ends after 700 ms of silence, 350 ms min, 15 s max)
    ─> 16 kHz WAV (src/voice/wav.ts, the hold-to-talk encoder)
    ─> onUtterance(wav)  (the same handler as TalkButton's onAudio)
```

- **Nothing is sent unless it is speech.** Silence, clicks shorter than 60 ms, blips under 350 ms,
  hiss (high zero-crossing rate) and steady noise (a fan, a mixer, a TV hum: loudness that hardly
  varies) never reach the server. Steady noise also lifts the adaptive noise floor. Server cost is
  bounded by what the owner actually says.
- **No ML model, no CDN.** The VAD is an energy + zero-crossing detector with an adaptive noise floor,
  bundled with the app. If AudioWorklet is missing, a ScriptProcessorNode feeds the same state machine.
- **Never hears itself.** `tts.web.ts` (Sarvam audio) and `browserTts.ts` (speechSynthesis) report when
  playback starts and ends (`src/voice/voiceActivity.ts`). Detection is paused while the app speaks and
  for 300 ms after. An utterance in progress when the app starts speaking is dropped.
- **No double send.** While the talk button (or space bar) is held, detection is paused too, so a held
  command is sent once, by hold-to-talk.
- **Auto-sleep.** After 25 s without an utterance the mic is released (the browser's recording
  indicator turns off) and the state becomes `asleep`. Tapping the talk button, or toggling again,
  wakes it.

States: `off | armed | listening | hearing | sending | speaking | asleep` (`armed` only with a wake word).

## App API

```ts
import { useListeningSession, toggleListening } from '@/voice/useListeningSession';

const hf = useListeningSession({
  onUtterance: (wav) => handleAudio(wav),   // the TalkButton onAudio handler
  onState: (s) => {},                       // optional
  onError: (code) => {},                    // optional: 'permission_denied' | 'no_device' | 'unsupported' | 'too_long' | 'failed'
});
<TalkButton onAudio={handleAudio} handsFree={hf.state} handsFreeLevel={hf.level} ... />
<Switch onPress={hf.toggle} />   // or toggleListening() from anywhere
```

## In the owner app

- **Where:** the talk dock (phone and desktop) has a second control, **Hands-free**: tap once to
  listen, tap again to stop. Next to it an always-visible line shows the state in the UI language
  (listening / hearing you / sending / speaking / asleep — tap to wake) with a live level bar. The
  talk button shows the same state while idle. Hold-to-talk works at any time.
- **One session:** `<HandsFreeHost/>` (`src/owner/HandsFreeDock.tsx`) mounts `useListeningSession`
  once in the owner layout and publishes its state to `useHandsFree` (`src/owner/handsFree.ts`).
  Utterances go through `sendOwnerAudio` (`src/owner/ownerAudio.ts`), the same path as the talk
  button, so with the camera open a hands-free command carries the camera frame too.
- **Wake word:** "Say 'Hey Annachi'" is shown only when the Porcupine engine is really running;
  without it the armed state is never mentioned.
- **Safety rules** (all in `src/owner/handsFree.ts`):
  - off when the tab is hidden (`visibilitychange`), on sign-out and when the shop changes;
  - off after **3 hands-free commands in a row that ended in an error**; the app says why (the
    last error) aloud and in a toast. A microphone error (blocked, no device) switches it off too;
  - **close countdown rule:** while a close is counting down (or being written), hands-free
    utterances are **dropped, not sent**, and the state line says "Not listening while the bill
    closes". The bill being closed is still the active bill, so "2 Parle-G" said in those 5 s would
    land on it. Listening continues, so "UPI vandhachu" / "cash" right after the countdown works
    hands-free. Hold-to-talk during the countdown is a deliberate act and is sent as before.
- **Settings:** "Start hands-free when I open the counter" (off by default, `localStorage`
  `annachikadai.handsfree.autostart`). It starts when the counter screen gains focus, unless the
  owner switched hands-free off by hand since the page loaded. Some browsers keep audio suspended
  until the first tap; the dock then shows "asleep — tap to wake" or simply waits for the first tap.

## Wake word ("Hey Annachi"), optional

With a wake word the session waits in `armed`: only the on-device wake word engine listens and no
audio leaves the device. Each "Hey Annachi" opens a window for one utterance plus 8 s of follow-up
(another command inside 8 s needs no wake word). Without it, hands-free listens directly.

The engine is Picovoice Porcupine Web. It is **not** a dependency: it is loaded with a guarded
dynamic `import()` only when everything below is in place. Otherwise the console says what is
missing and hands-free works without a wake word.

Setup:

1. Create a free account at console.picovoice.ai and copy the AccessKey.
2. In the Picovoice console, train the keyword "Hey Annachi" for platform **Web (WASM)** and download
   the `.ppn`. Save it as `public/wake/hey-annachi.ppn`.
3. Download the Porcupine model `porcupine_params.pv` (English) from the Porcupine GitHub repo
   (`lib/common/porcupine_params.pv`) and save it as `public/wake/porcupine_params.pv`.
   Both files are served from your own origin; nothing is fetched from a CDN.
4. Install the packages: `npx expo install @picovoice/porcupine-web @picovoice/web-voice-processor`.
5. Set `EXPO_PUBLIC_PICOVOICE_ACCESS_KEY=<key>` in `.env` (and in Vercel), then rebuild
   (`npm run build:web`; the value is inlined at build time).
6. Open the app, toggle hands-free on: the button reads "Say “Hey Annachi”".

Notes: the AccessKey is public once it is in the bundle (like the anon key); Picovoice validates it
online on first start. The adapter (`src/voice/wakeWordLoader.web.ts`) follows the Porcupine Web v3
API (`PorcupineWorker.create(accessKey, keywords, callback, model)` and
`WebVoiceProcessor.subscribe`); it has not been run against a real key in this repo.

## Speaker lock: why not yet

Locking hands-free to the owner's voice is a roadmap item, not in this build. At a kirana counter
several people talk at once, close to the mic and over each other; on-device speaker verification
on short, overlapping, noisy utterances is unreliable (it would both reject the owner and accept
customers). The practical lock today is physical: a close-talk earphone or collar mic for the owner,
plus the wake word, so only speech that is loud at the owner's mic and follows "Hey Annachi" is sent.

## Tuning

Defaults are in `DEFAULT_VAD_CONFIG` (`src/voice/vad.ts`): `thresholdRatio` 3 (≈ +9.5 dB over the
noise floor), `onsetMs` 60, `hangoverMs` 700, `minUtteranceMs` 350, `maxUtteranceMs` 15 000. In a
very loud shop raise `thresholdRatio`; if words get cut, raise `hangoverMs`.
