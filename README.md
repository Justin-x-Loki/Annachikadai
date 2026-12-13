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

### Serve over HTTPS on your network (test on a phone's browser)

Phone browsers give a page the microphone and camera only over HTTPS, so `http://<pc-ip>:8081`
loads but cannot listen or scan. To serve over HTTPS instead:

```bash
npm run serve:https     # builds dist/, then serves https://localhost:8443 and https://<pc-ip>:8443
```

The first run creates a self-signed certificate in `.certs/` (gitignored) with `openssl` (Git for
Windows ships it). The certificate covers `localhost`, `127.0.0.1` and this PC's IPv4 addresses, and a
new one is made when those addresses change. The browser warns about it once: accept it. Open the
`https://<pc-ip>:8443` address the script prints on a phone on the same Wi-Fi. If the page does not
load, allow Node through the Windows firewall for private networks.

- The script serves a static build. After changing code, run `npm run serve:https` again.
- `npx tsx scripts/serve-https.ts` serves the existing `dist/` without rebuilding. Add `--new-cert`
  to make a new certificate. Set `HTTPS_PORT` to use another port.
- Voice calls go to the `voice` Edge Function, which accepts only `http://localhost` origins plus
  `ALLOWED_ORIGINS`. For voice from these addresses, add them to that secret:
  `supabase secrets set ALLOWED_ORIGINS="https://localhost:8443,https://<pc-ip>:8443"`. List any
  origins already set too, because this replaces the whole list.

## Environment variables

All are public (inlined into the web bundle) and protected by Supabase row-level security.

| Variable | Description |
|---|---|
| `EXPO_PUBLIC_SUPABASE_URL` | Supabase project URL, `https://<project-ref>.supabase.co` |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Supabase publishable key (`sb_publishable_...`) |
| `EXPO_PUBLIC_SUPABASE_REGION` | Region of the Supabase project, e.g. `ap-south-1` (Edge Functions are invoked here) |
| `EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX` | Demo owner login prefix: `<prefix>-<n>@annachikadai.test` (default `demo-owner`) |
| `EXPO_PUBLIC_DEMO_OWNER_PASSWORD` | Demo owner password (public by design) |
| `EXPO_PUBLIC_PICOVOICE_ACCESS_KEY` | Optional. Picovoice AccessKey for the "Hey Annachi" wake word in hands-free mode. Unset = no wake word (hands-free still works). Also needs two files in `public/wake/` and two npm packages: see `docs/hands-free.md`. |

AI keys are never in the app. Speech-to-text (Sarvam AI) and the intent LLM (OpenRouter) are called
only from the `voice` Edge Function, which reads these secrets: `SARVAM_API_KEY`,
`OPENROUTER_API_KEY`, `LLM_MODEL`, optional `LLM_FALLBACK_MODELS`, `ALLOWED_ORIGINS`, and optional
`LLM_VISION_MODEL` (the OpenRouter model that reads a photo for "Scan an item"; default
`anthropic/claude-haiku-5.5`, falling back to the first `LLM_FALLBACK_MODELS` entry), and optional
`BARCODE_LOOKUP` (unset = off; `openfoodfacts` looks unknown barcodes up in Open Food Facts to
prefill a new item's name and pack, see "Barcodes").
Spoken replies come from Sarvam text-to-speech (bulbul) through the `tts` Edge Function, which reads
`SARVAM_API_KEY`, `ALLOWED_ORIGINS` and three optional voice settings: `SARVAM_TTS_SPEAKER` (a
speaker name for the model, e.g. `kavya`; default is Sarvam's own default speaker),
`SARVAM_TTS_MODEL` (default `bulbul:v3`) and `SARVAM_TTS_PACE` (0.5 to 2.0). If the function fails
or takes over 6 s, the app speaks with the browser's built-in voice instead.
The service-role key (`SUPABASE_SERVICE_ROLE_KEY`) is used only by the seed script and integration
tests, from a gitignored `.env.local`.

## Go-live order

Run these in order. Migrations 0009 to 0014 are applied on the hosted demo project (10 Dec 2026).
Migrations 0015 to 0019 have only been run against a local PostgreSQL 16, not against hosted Supabase.

1. **Scratch project first.** Apply migrations 0001 to 0019 (`supabase/migrations/`, in file-name
   order) to a throwaway project or branch. Try `adjust_stock`, `get_expiring`, `create_product`
   (with and without `p_gtin`), `set_product_gtin` and `get_briefing` as an owner, and run `npm run seed -- --reset-demo` there (needs
   `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`).
2. **Type-check the Edge Functions:** `cd supabase/functions && deno check voice/index.ts tts/index.ts`.
3. **Production migrations 0015, 0016, 0017, 0018, 0019**, in that order (`supabase db push --linked`,
   or paste each file into the SQL editor): shop settings + UI language, expiry (`get_expiring`, the
   4-argument `adjust_stock`, `set_expiry`), `create_product`, `set_price` `above_mrp`, and barcodes
   (`products.gtin`, `create_product` with `p_gtin`, `set_product_gtin`). The app keeps working on a
   database without them (settings, expiry and "Add item" then fail with a clear message; barcode
   chips always say "new item" and saving a barcode fails). Then **0020** (running bill numbers) and
   **0021** (`stock_batches`: stock by delivery, each with its own expiry; it backfills itself, and
   `npm run seed -- --reset-demo` rebuilds the batches). The app also runs without 0021: expiry is
   then one date per item, without quantities.
4. **Deploy the voice function after the migrations, 0019 included**: `supabase secrets set
   LLM_VISION_MODEL=...` (optional; the default is used when unset), then `supabase functions deploy
   voice`. The new voice function selects `products.gtin` (0019; if the column is missing it falls
   back to the old select, without barcodes, rather than failing) and reads `get_expiring` (0016) for
   "enna expire aagudhu", degrading to a list-less answer without it. Leave `BARCODE_LOOKUP` unset
   unless you want the Open Food Facts prefill (`supabase secrets set BARCODE_LOOKUP=openfoodfacts`).
   Redeploy `tts` too if it changed (`supabase functions deploy tts`).
5. **`ALLOWED_ORIGINS`** must list the app origin (comma-separated, no trailing slash); redeploy both
   functions after changing it:
   ```bash
   supabase secrets set ALLOWED_ORIGINS="https://<your-app>.vercel.app,http://localhost:3000"
   supabase functions deploy voice
   supabase functions deploy tts
   ```
6. **Reseed:** `npm run seed -- --reset-demo`. It wipes demo bills, orders and learned aliases,
   restores stock, prices, demo shop names and `demo.*` UPI IDs, and puts expiry dates on 8
   perishables per shop. "Yesterday", the expiry dates and the 400-day history are relative to the
   day it runs, so reseed on demo day. Add `--reset-onboarding` only to demo the first-run language
   screen.
7. **Deploy the static export** (`npm run build:web`, output `dist/`). On Vercel: set the
   `EXPO_PUBLIC_*` variables for the Production environment (the Picovoice key only if you set up
   the wake word), then `vercel --prod`. `vercel.json` already sets the build command, the `dist`
   output folder and a catch-all rewrite so deep links such as `/owner/counter` load. Redeploy after
   changing a variable. On Netlify or Cloudflare Pages use the same build command and add a
   catch-all rewrite to `/index.html`.

Install on a phone: open the hosted URL in Chrome on Android, menu, "Add to Home screen". The export
carries a web app manifest and icons (`public/manifest.json`).

## Hands-free listening

On the owner talk dock, tap **Hands-free** once and just talk; tap it again to stop. Speech is
detected on the device (no audio is sent until someone speaks), sent like a held command, and the app
never re-hears its own reply. The dock shows the state in the UI language: listening, hearing you,
sending, speaking, or asleep (after 25 s of quiet; tap to wake), with a live level bar. Hold-to-talk
keeps working at any time. With the optional wake word set up (`EXPO_PUBLIC_PICOVOICE_ACCESS_KEY`,
`docs/hands-free.md`) the dock reads "Say 'Hey Annachi'" instead and nothing is captured until then.

Hands-free switches itself off when the tab is hidden, on sign-out, when the shop changes, and after
three commands in a row that failed (it says why). While a close is counting down, hands-free speech
is ignored (not sent) so a stray word cannot land on the bill being closed; "UPI vandhachu" after the
countdown works as usual. Settings has "Start hands-free when I open the counter" (off by default,
stored on this device). Web only. Details: `docs/hands-free.md`.

## Scan an item

"Scan item" (Stock, More on the counter, or the camera button next to the talk button on the counter) opens the rear camera. Hold the talk button while
showing the pack and say what to do, for example `idha add panniko, pathu vandhu iruku` ("add this,
ten came in"). The frame at the moment you start talking goes with that one voice request; the
`voice` function reads the pack with `LLM_VISION_MODEL`. A known item becomes a stock receipt with
Undo; a new one opens a prefilled confirm card (name, pack, rate, MRP, quantity, expiry, with "did
you mean" chips) and nothing is written until you confirm (tap, or say `seri` / `haan` / `ok`).
The camera needs HTTPS or `localhost`.

**Barcodes.** While the camera is open it also reads EAN-13, EAN-8, UPC-A and UPC-E barcodes (QR
codes are ignored), with the browser's built-in detector where there is one and a bundled decoder
otherwise (loaded only when the camera opens). A code counts only when the same number is read in 3
separate frames with no other number in between (2 with the built-in detector; a captured photo is
read from two crops that must agree; a typed code is taken at once), because noisy webcam frames can
decode to a wrong number whose check digit still passes. The chip shows every digit ("Barcode 6 291007
901085") and what to do next: "Matched: Parle-G Biscuits 130 g · tap to add stock" when the shop sells
that item (tap for "How many came in?" and a quantity: scan and tap, no speech needed), or "Not linked
to any item in your shop yet. Say the item name to link it, or tap to add a new item." when not (tap
opens the new-item card with the barcode on it). After a receipt or a new item the sheet says which
case happened ("Matched: …, +10. Stock 34." / "New item added: … Barcode saved."). When you speak
while a barcode is in view, the code goes with the request: a known item is received straight away
(the photo is not read, so it is faster), and for an unknown code the photo is read as before and
the code rides along, so confirming the new item, picking a "did you mean" chip, or tapping "Save
barcode" after a photo match teaches it. Naming one item while an unknown code is in view links it
too: a new item said by voice (`pudhu item Britannia 50-50, pathu packet, pathu rubai`) is created
with the barcode, an existing item said by name offers "Save barcode". From then on that pack is recognised instantly. An item's
barcode is never overwritten. Barcodes are shared by all shops (products are global). The seed
carries no barcodes; every shop learns them on first confirm.

**The camera is for stock only.** While the sheet is open every voice request says so
(`context.mode: 'scan'`) and the `voice` function never returns a bill line, a bill switch, a close
or a payment: a named product is a stock receipt (`Parle-G, pathu` = 10 in), `90 rupees` is that
item's rate, a missing or doubtful quantity (`fifty fifty`) asks "How many came in?", and a bill
command gets a short "scanning stock" line. No "idha" is needed: with a barcode in view `pathu`
alone is enough. The app also drops any bill intent that arrives while the sheet is open, and
hands-free pauses until the sheet closes. Without a native detector (Chrome on Windows / Linux) the
bundled decoder is zxing-cpp as WebAssembly, served from this site (`public/zxing/<version>/`), with
the JS decoder as fallback. If a pack will not scan: hold it inside the guide box 15–20 cm away, use
"Capture photo" (one sharp still, heavier decode), or "Type barcode".

## Settings and UPI ID

Owner Settings (gear on the counter, or say `open settings`) sets the app language (Tamil, Hindi,
English; spoken replies follow it), the shop name and the UPI ID used in the bill QR. The language is
kept on the device, so devices signed in to the same shop can each use their own; a device that has
not chosen uses the shop's default. The shop name and UPI ID are shared by the whole shop. The demo
shops ship with `demo.*` UPI IDs, and the close sheet warns until a real one is saved. A first-run
screen asks for the language once per shop.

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

## Tests

```bash
npm test             # unit tests: 46 files, 783 tests (currently all passing)
npm run test:int     # integration tests against a hosted Supabase project (service-role key needed)
```

`npm test` needs no network. The integration project has not been run for round 3.

## Known limits

- Web app, installable as a PWA. A native Android build does not exist yet; the recorder and
  text-to-speech are web-only.
- No offline sync: the app needs the network (there is no service worker). Open bills are kept in
  the browser's local storage.
- No receipt printing.
- No rate limit on the `voice` and `tts` functions: any session can spend Sarvam and OpenRouter
  credit.
- The demo owner password ships in the bundle (`EXPO_PUBLIC_*`), so anyone with the URL can sign in
  as a demo owner. Rotate it after the event.
- Customers can read stock counts (row-level security on `shop_products`); see the audit, section 6.4.
- Tamil and Hindi wording still needs a native-speaker check. Errors raised by the database (for
  example "only 7 in stock") are shown in English.

## More

- `docs/spikes.md`: engineering log of the Wave 0 spikes (platform facts, voice and matcher findings).
- `docs/round3-audit.md`: round 3 audit, bug list and plan.
- `docs/round3-review.md`: independent review of the round 3 integration (what was executed, what was not).

## Tech stack

Expo (React Native + Expo Router, TypeScript) on the web via react-native-web; Supabase (Postgres
with RLS, Auth, Realtime, Edge Functions on Deno); Sarvam AI speech-to-text and an OpenRouter LLM
behind the `voice` function; zustand, zod, fuse.js; Vitest; nginx in Docker.
