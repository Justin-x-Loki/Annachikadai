# Annachikadai (அண்ணாச்சி கடை)

A voice-first app for neighbourhood kirana shops. The owner bills customers by speaking in mixed
Tamil / Hindi / English and gets a receipt with a UPI QR. Customers ask by voice, order ahead and
pick up with a 4-digit code. Expo web app + Supabase (Postgres, Auth, Realtime, one Edge Function).

## Try it in 60 seconds

Hold the big talk button, say the line, release, wait for the spoken reply.

**Customer** (second phone or tab, any of the three shops): hold the talk button and say
`2 Parle-G`, then place the order. Note the 4-digit order code it shows (for example `4821`).

**Owner** (sign in as the Mylapore owner, Bill tab; run `npm run seed -- --reset-demo` first):

| # | Say | You should see / hear |
|---|---|---|
| 1 | `briefing` | Today's briefing is spoken in Tamil |
| 2 | `stop` | Speech stops |
| 3 | `Bill 1, rendu kilo sakkarai, Fortune rice bran oil one litre` | Bill 1 with 2 kg sugar and 1 rice bran oil, total ₹263 |
| 4 | `order 4 8 2 1 ready` | Order marked ready |
| 5 | `4821 pickup` | Order loaded on Bill 2 |
| 6 | `Bill 2 close` | QR sheet, 5 second countdown with Undo |
| 7 | `UPI vandhachu` | "Paid · UPI" |
| 8 | `Surf evlo irukku?` | Both Surf packs with exact counts (Mylapore: 13 and 48) |
| 9 | `maal aaya, pathu chhota Surf` | "Stock in: 10 × Surf Excel 500 g", with Undo |

Typed fallback for any line: More, then "Type what you would say". The live-demo checklist is in
`docs/round3-audit.md` section 7.

## Run with Docker

```bash
docker compose up --build
```

Open http://localhost:3000. Use `localhost`: browsers give a page the microphone only over HTTPS or
on `localhost`. With no `.env` the app still starts and shows a "Backend key not set" banner. To
connect it to Supabase:

```bash
cp .env.example .env    # fill in the public values (table below)
docker compose up --build
```

The values are baked in at build time, so rebuild (`--build`) after changing `.env`.

## Run for development

Requires Node.js 22.13 or newer.

```bash
npm ci
cp .env.example .env    # fill in the values
npm run web             # http://localhost:8081
```

Checks: `npm run typecheck`, `npm run lint`, `npm test`.

## Environment variables

All are public (inlined into the web bundle) and protected by Supabase row-level security.

| Variable | Description |
|---|---|
| `EXPO_PUBLIC_SUPABASE_URL` | Supabase project URL, `https://<project-ref>.supabase.co` |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Supabase publishable key (`sb_publishable_...`) |
| `EXPO_PUBLIC_SUPABASE_REGION` | Region of the Supabase project, e.g. `ap-south-1` (Edge Functions are invoked here) |
| `EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX` | Demo owner login prefix: `<prefix>-<n>@annachikadai.test` (default `demo-owner`) |
| `EXPO_PUBLIC_DEMO_OWNER_PASSWORD` | Demo owner password (public by design) |

AI keys are never in the app. Speech-to-text (Sarvam AI) and the intent LLM (OpenRouter) are called
only from the `voice` Edge Function, which reads these secrets: `SARVAM_API_KEY`,
`OPENROUTER_API_KEY`, `LLM_MODEL`, optional `LLM_FALLBACK_MODELS`, and `ALLOWED_ORIGINS`.
The service-role key (`SUPABASE_SERVICE_ROLE_KEY`) is used only by the seed script and integration
tests, from a gitignored `.env.local`.

## Go-live order

Run these in order. Migrations 0009, 0010 and 0011 have only been run against a local PostgreSQL 16,
not against a hosted Supabase project.

1. **Scratch project first.** Apply migrations 0001 to 0011 (`supabase/migrations/`, in file-name
   order) to a throwaway project or branch. Try `adjust_stock` and `get_briefing` as an owner, and
   run `npm run seed -- --reset-demo` there (needs `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`).
2. **Type-check the Edge Function:** `cd supabase/functions && deno check voice/index.ts`.
3. **Production migrations**, in order: 0009, 0010, 0011 (`supabase db push --linked`, or paste each
   file into the SQL editor).
4. **Deploy the voice function after migration 0010** (`supabase functions deploy voice`). It writes
   the `voice_events` columns that 0010 adds; with 0010 missing, those inserts fail.
5. **Set `ALLOWED_ORIGINS`** and redeploy the function so it picks the secret up. The function
   answers browsers only from `localhost`, `127.0.0.1` and the listed origins (comma-separated, no
   trailing slash):
   ```bash
   supabase secrets set ALLOWED_ORIGINS="https://<your-app>.vercel.app,http://localhost:3000"
   supabase functions deploy voice
   ```
6. **Reseed on demo day:** `npm run seed -- --reset-demo`. It wipes demo bills, orders and learned
   aliases and restores stock and prices. "Yesterday" and the 400-day history are relative to the
   day it runs.
7. **Deploy the static export** (`npm run build:web`, output `dist/`). On Vercel: set the five
   `EXPO_PUBLIC_*` variables for the Production environment, then `vercel --prod`. `vercel.json`
   already sets the build command, the `dist` output folder and a catch-all rewrite so deep links
   such as `/owner/counter` load. Redeploy after changing a variable. On Netlify or Cloudflare Pages
   use the same build command and add a catch-all rewrite to `/index.html`.

Install on a phone: open the hosted URL in Chrome on Android, menu, "Add to Home screen". The export
carries a web app manifest and icons (`public/manifest.json`).

## How a voice command is processed

```mermaid
flowchart LR
  A[Hold to talk] --> B[Sarvam speech-to-text]
  B --> C[Pre-normalise]
  C --> D[Segment]
  D --> E[Match against shop catalogue and aliases]
  E -->|clear match| F[Fast path]
  E -->|unclear| G[LLM proposes intents]
  F --> H[Code validates]
  G --> H
  H --> I[Apply via RPC]
  I --> J[Spoken echo]
```

The LLM never invents a product id: the code validates every intent against the shop catalogue
before anything is applied, and every write is an owner-checked RPC. The pipeline lives in
`supabase/functions/_shared/voice/`.

## What is real and what is simulated

- Real rows written by the app: bills, stock movements, orders, prices, learned aliases.
- **Simulated demo data:** the sales history behind the briefing (400 days of daily units per
  product, `supabase/seed/history.ts`), yesterday's bills, and the festival data (Pongal,
  14 January 2027, in the `festivals` table).
- Seeded shops: three Chennai shops, Annachi Provisions (Mylapore), Sri Murugan Stores (T. Nagar)
  and Lakshmi Mart (Velachery), with demo owner logins.

## Android APK (experimental)

The same code builds as a native Android app (Expo SDK 58, React Native new architecture, Hermes).
**No APK has been built or run on a device yet**: the native recorder, text-to-speech and storage
were written against the SDK 58 docs and only checked by bundling (`npx expo export -p android`).
See the manual checklist below before trusting it.

What differs from the web build: the recorder uses `expo-audio`'s `AudioStream` (PCM, encoded to
the same 16 kHz mono WAV the web sends), text-to-speech uses the phone's engine through
`expo-speech`, the session, open bills and cart live in AsyncStorage instead of localStorage, the
receipt goes through the Android share sheet, and "order ready" shows an in-app banner plus speech
(no system notification). Space-bar hold and mic pre-warm are web-only.

The `EXPO_PUBLIC_*` values from [Environment variables](#environment-variables) are inlined at build
time, so a build without them opens on the "Backend key not set" banner.

### Route A: EAS Build in the cloud (needs a free Expo account)

```bash
npx eas-cli@latest login
npx eas-cli@latest init                      # links the project, writes extra.eas.projectId into app.json
# once per variable: .env is gitignored, so EAS never sees it. The preview profile reads "preview".
npx eas-cli@latest env:set --environment preview --visibility plaintext \
  --name EXPO_PUBLIC_SUPABASE_URL --value https://<project-ref>.supabase.co
#   ...repeat for EXPO_PUBLIC_SUPABASE_ANON_KEY, EXPO_PUBLIC_SUPABASE_REGION,
#   EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX, EXPO_PUBLIC_DEMO_OWNER_PASSWORD
npx eas-cli@latest build -p android --profile preview
```

The build ends with a download link and QR code for an installable `.apk` (`eas.json` →
`build.preview.android.buildType: "apk"`). Let EAS generate the Android keystore when asked.
Use plain-text or sensitive visibility, not secret: these values are bundled into the app anyway.

### Route B: local Gradle build (needs Android Studio, its JDK and the Android SDK)

```bash
cp .env.example .env                         # fill in the EXPO_PUBLIC_* values; Metro inlines them
npm ci
npx expo prebuild -p android                 # generates ./android (gitignored; never edit it by hand)
cd android && ./gradlew assembleRelease
# APK: android/app/build/outputs/apk/release/app-release.apk
adb install -r app/build/outputs/apk/release/app-release.apk
```

Set `ANDROID_HOME` (or `android/local.properties` with `sdk.dir=...`) and `JAVA_HOME` to the JDK
bundled with Android Studio. The generated project signs release builds with the debug keystore,
which is fine for sideloading a test APK and not for the Play Store. Rerun
`npx expo prebuild -p android --clean` after changing `app.json` or adding a native package.

### Backend: nothing to change for native requests

CORS is a browser rule. React Native's `fetch` sends no `Origin` header, and
`supabase/functions/_shared/voice/cors.ts` only decides whether to add
`Access-Control-Allow-Origin`; `voice/index.ts` never refuses a request because of its origin. A
request without an `Origin` is processed normally (JWT checked at the gateway and in the function)
and simply gets no `Access-Control-Allow-Origin` header, which the app does not need.
`ALLOWED_ORIGINS` therefore needs no entry for the APK (a unit test pins this).

### First-APK checklist (real phone)

1. Install the APK, open it: the start screen shows (no "Backend key not set" banner).
2. Sign in as a demo owner. Kill the app from recents and reopen: still signed in.
3. Counter: hold the talk button. Android asks for the microphone: **Deny**. The button says
   "Microphone not allowed". Hold again, choose **Don't allow** again (or deny twice): it now says
   "Microphone blocked" and shows **Open Settings**; tapping it opens the app's settings page.
   Allow the microphone there, come back.
4. Hold to talk: the yellow meter moves with your voice; release: "Thinking…", then the bill
   updates and the echo is spoken. Try Tamil ("rendu kilo arisi"), Hindi and English.
5. Hold for more than 15 seconds: recording stops by itself with "Stopped at 15 seconds" and is sent.
6. A tap (under ~0.3 s) shows "Too short".
7. TTS in Tamil: play the briefing in Tamil. If the phone has no Tamil voice it should fall back
   to English with the notice; install "Tamil" in Settings › Text-to-speech › Google › voice data
   and retry.
8. Bill persistence: add two items to a bill, kill the app, reopen: the open bill and its lines
   are still there; undo still works.
9. Close the bill by voice ("bill onnu close"): the UPI QR is visible and scannable by a UPI app;
   Share opens the Android share sheet with the receipt text.
10. Order ready: on a second phone (or the web app) as a customer, place an order; on the owner
    phone the Orders tab beeps and highlights it. Mark it ready: the customer phone shows a
    "ready for pickup" banner and speaks it.
11. Put the app in the background for a few minutes and return: orders and stock refresh.
12. Airplane mode, hold to talk: an error message appears within ~10 s, the app does not hang.

## Tests

```bash
npm test             # unit tests: 26 files, 482 tests (currently all passing)
npm run test:int     # integration tests against a hosted Supabase project (service-role key needed)
```

`npm test` needs no network. The integration project has not been run for round 3.

## Known limits

- Web app, installable as a PWA. The Android build (see [Android APK](#android-apk-experimental))
  is untested on a device.
- No offline sync: the app needs the network (there is no service worker). Open bills are kept in
  the browser's local storage.
- No receipt printing.
- No rate limit on the `voice` function: any session can spend Sarvam and OpenRouter credit.
- The demo owner password ships in the bundle (`EXPO_PUBLIC_*`), so anyone with the URL can sign in
  as a demo owner. Rotate it after the event.
- Customers can read stock counts (row-level security on `shop_products`); see the audit, section 6.4.
- Tamil and Hindi spoken wording still needs a native-speaker check; app-generated close and error
  messages are English only.

## More

- `docs/spikes.md`: engineering log of the Wave 0 spikes (platform facts, voice and matcher findings).
- `docs/round3-audit.md`: round 3 audit, bug list and plan.
- `docs/round3-review.md`: independent review of the round 3 integration (what was executed, what was not).

## Tech stack

Expo (React Native + Expo Router, TypeScript) on the web via react-native-web; Supabase (Postgres
with RLS, Auth, Realtime, Edge Functions on Deno); Sarvam AI speech-to-text and an OpenRouter LLM
behind the `voice` function; zustand, zod, fuse.js; Vitest; nginx in Docker.
