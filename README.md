# Annachikadai (அண்ணாச்சி கடை)

A voice-first app for neighbourhood kirana shops. The owner bills customers by speaking in mixed
Tamil / Hindi / English and gets a receipt with a UPI QR, receives stock with expiry dates, adds new
items as a spoken dialogue, scans barcodes, and hears a morning briefing with a festival demand
warning. Customers ask by voice, order ahead and pick up with a 4-digit code. Expo web app +
Supabase (Postgres, Auth, Realtime, two Edge Functions).

## What we built beyond the APIs

Two outside services are used: Sarvam turns speech into text (and text into speech), and a Claude
model (through OpenRouter) reads the sentences our own rules cannot. Everything between the
microphone and the database is our code, and a typical bill sentence never reaches the model.

| Layer | What it does | Where |
|---|---|---|
| Parser | Mixed Tamil / Hindi / English: number words (`irupathu anju` = 25), fractions (`ara kilo`, `dedh kilo`), units, pack sizes, bill endings (`bill two-la`, `bill onnukku`), command tails (`close panniru`) | `supabase/functions/_shared/lang/` |
| Matcher | Each shop's own items and learned words, sound-alike matching (`Milk Biggies` finds Milk Bikis), names that contain numbers (`Britannia fifty fifty`) | `lang/match.ts`, `voice/number-names.ts` |
| Fast path | Clear sentences are answered by rules alone, with no model call (about 40 to 100 ms on the server after speech-to-text) | `voice/fastpath.ts` |
| Checks on the model | Every item, quantity, price and bill number the model returns is validated in code before anything is written | `voice/validate.ts` |
| Ask, never guess | An unclear item, a doubled number, half a packet, a pack size that does not exist, a rate change over 3 times, a quantity over 200: the app asks, with choices to tap | `voice/validate.ts`, `voice/pack-doubt.ts` |
| Follow-up answers | A spoken answer completes the question on screen (`ten` after "How many came in?"); a new item is added as a dialogue (name, quantity, price, `seri`) | `voice/pipeline.ts`, `voice/new-item.ts` |
| Camera | Barcodes are trusted only after three matching reads, with three decoders in fallback order; the bill-page scan can add only the scanned item | `src/voice/barcode*.ts`, `voice/scan*.ts` |
| Money and stock | All writes go through owner-checked database functions; the server re-prices at close; closing and paying are safe to repeat; every stock change is logged and has Undo | `supabase/migrations/` |
| Expiry batches | Each delivery is its own batch with its own date; sales take good stock first; the shelf shows "5 expired · 10 till 12 Mar" | migration `0021` |
| Briefing | Yesterday's sales, low and out-of-stock items, expiring quantities, and a festival warning from the same week last year | migrations `0011`, `0016` |
| Access | Row-level security per shop; owners act only on their own shop; customers cannot see bills | `supabase/migrations/` |

**When a service fails:** if the model is slow or down, rules fill the new-item card and billing on
the fast path is unaffected; an echo of our own hint list from the speech service is detected and
ignored; provider errors become "say it again", never a raw error; with no camera permission "Type
barcode" is available at once; and every action also has a typed box, chips or a button.

**Tests:** 1,465 unit tests, including replays of the real sentences that failed in our own phone
testing, and a comparison test that proves ordinary bill sentences give the same result after each
change.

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
| 10 | `Bill 1, oru Parle-G, rendu kilo sakkarai` then `last item cancel` | Only the last line is removed |
| 11 | `half Maggi` | "Maggi is sold per packet. How many packets?" |
| 12 | `Bill 1 close`, then `khata-la podu` | The bill is saved as "Credit (unpaid)" |
| 13 | `add new item`, then answer the three questions, then `seri` | A new item with its name, quantity and price |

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
npm run warmstart       # same, but skips the build when dist/ is newer than the sources
```

`npm run warmstart` rebuilds only when `dist/` is missing or something in `app/`, `src/`, `assets/`,
`public/`, `app.json` or a `.env` file changed since the last build. `--build` forces a rebuild and
`--new-cert` a new certificate (`npm run warmstart -- --build`).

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

Run these in order. Migrations 0001 to 0021 are applied on the hosted demo project (12 Dec 2026).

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

"Scan item" on the Stock page, or the Scan button next to the talk button on the bill page, opens the rear camera. Hold the talk button while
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

**Two sheets, by where you open it.** From the Stock page the sheet is "Receive stock": every voice
request says so (`context.mode: 'scan'`) and the `voice` function never returns a bill line, a bill
switch, a close or a payment. A named product is a stock receipt (`Parle-G, pathu` = 10 in),
`90 rupees` is that item's rate, a missing or doubtful quantity (`fifty fifty`) asks "How many came
in?", and a bill command gets a short "scanning stock" line. No "idha" is needed: with a barcode in
view `pathu` alone is enough. From the bill page (the Scan button beside the talk button) the sheet is "Add to bill" (`scan_target: 'bill'`): a known barcode plus a quantity
(`indha item pathu add pannikko`, `add ten to bill two`) adds that item to the bill, with no quantity
it asks "How many?", an unknown barcode says "Not in your shop yet. Add it from Stock first.", and
speech alone can never add a line, so a bystander's words cannot land on a bill. The app also drops
any intent that does not fit the open sheet, and hands-free pauses until the sheet closes. Without a native detector (Chrome on Windows / Linux) the
bundled decoder is zxing-cpp as WebAssembly, served from this site (`public/zxing/<version>/`), with
the JS decoder as fallback. If a pack will not scan: hold it inside the guide box 15–20 cm away, use
"Capture photo" (one sharp still, heavier decode), or "Type barcode".

## Stock, expiry and new items by voice

- **Stock in:** `maal aaya, pathu Milk Bikis`, `Amul butter pathu vandhirukku, expiry March`. A pack
  size said aloud picks the pack and is never the quantity. If a quantity was said but not understood,
  nothing is written and the app asks "How many came in?".
- **Batches:** each delivery is its own batch (migration 0021). An item with old and new stock shows
  "5 expired · 10 till 12 Mar". Sales take unexpired stock first, earliest date first; the "−" button
  on the Stock page removes expired stock first. Billing an item with only expired stock adds an
  "expired" tag to the line and says so. `enna expire aagudhu` lists expired items apart from those
  expiring soon.
- **Rates:** `Surf Excel 1 kg rate 115` changes that pack, with Undo. A change of more than 3 times
  asks first ("Change Parle-G Biscuits 130 g from ₹10 to ₹500?"), and a rate above MRP is flagged.
- **New item as a dialogue:** `add new item` opens a card that asks for the name, the quantity and
  the price, one at a time; each spoken answer fills it, one sentence can fill several fields
  (`hundred grams pack, ten rupees, ten quantity`), and `seri` saves it. `pudhu item Tiger biscuit,
  anju rubai, irupadhu packet` does it in one sentence. "New item" always opens the confirm card and
  never changes an existing item; an item with the same name already in the shop is offered first.

## Bills, credit and the Bill box

- `last item cancel` and `<item> venaam` remove one line; only a sentence that names the bill
  (`Bill 2 cancel`) cancels it, with Undo. `Bill 1 total evlo` reads the total.
- After a close, `cash`, `UPI vandhachu` or `khata-la podu` records how it was paid. Credit is a
  label on the bill ("Credit (unpaid)"); there is no per-customer ledger yet.
- The **Bill box** tab lists every closed bill of a day with its running invoice number (migration
  0020), items, payment mode and the day's totals by cash, UPI and credit.
- Sentences about discounts, offers, damage or expiry (`Surf 5 rupees discount`, `Maggi expire
  aagiduchu`) never add a bill line; the app says what to do instead.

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
npm test             # unit tests: 75 files, 1,465 tests (all passing on 12 Dec 2026)
npm run test:int     # integration tests against a hosted Supabase project (service-role key needed)
```

`npm test` needs no network. The integration project has not been run for round 3. On 12 Dec 2026
the core flows were also driven end to end in a browser against the hosted project (typed commands,
about 60 sentences) and checked against the database; real speech in a noisy room is not covered by
any automated test.

## Known limits

- Web app, installable as a PWA. Running in Expo Go on a phone is experimental; the camera sheet,
  barcode decoders and hands-free listening were built and tested for the browser.
- Accuracy on real speech in a noisy shop has not been measured. Hold-to-talk is the reliable mode;
  hands-free listening is not tuned for a loud room.
- Credit is a label on a bill, with no customer name or balance.
- A customer's screen shows an item with only expired stock as out of stock, but the order function
  itself still counts expired packets.
- Payment is confirmed by the owner, not by the bank.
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
