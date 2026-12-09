# Annachikadai (அண்ணாச்சி கடை)

A voice-first app for neighbourhood kirana shops. The owner bills customers by speaking in
mixed Tamil / Hindi / English ("Bill 1, rendu kilo sakkarai, Fortune wala tel one litre…") and gets
a receipt with a UPI QR. Customers ask what's in stock by voice, order ahead and pick up with a 4-digit code.

## Run with Docker

```bash
docker compose up --build
```

Open http://localhost:3000.

With no `.env` the app still starts and shows its main screen with a "Backend key not set" banner.
To connect it to the Supabase backend:

```bash
cp .env.example .env    # fill in the public Supabase values below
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

## Deploy to a hosted HTTPS URL

Phones give a web page the microphone only over HTTPS (or on `localhost`), so the phone demo needs a
hosted build. The app is a static single-page export; any static host works. `vercel.json` is set up
for Vercel: it builds with `expo export -p web`, serves `dist/` and sends every path to `index.html`
so deep links such as `/owner/counter` load.

```bash
# one-off: npm i -g vercel && vercel login && vercel link
# set the five EXPO_PUBLIC_* variables (table below) for the Production environment, then:
vercel --prod
```

The variables are inlined at build time: set them in the Vercel project (or `vercel env add`) before
deploying, and redeploy after changing one. On Netlify or Cloudflare Pages use the same build command
and output folder, and add a catch-all rewrite to `/index.html`.

**After the first deploy, allow the new origin on the voice function.** The `voice` Edge Function
answers browsers only from `http://localhost:*`, `http://127.0.0.1:*` and the origins listed in its
`ALLOWED_ORIGINS` secret (comma-separated, no trailing slash). Without this the hosted app loads but
every voice call fails with a CORS error.

```bash
supabase secrets set ALLOWED_ORIGINS="https://<your-app>.vercel.app,http://localhost:3000"
supabase functions deploy voice
```

List every origin you will open the app from: the production URL, any preview URL you rehearse on,
and `http://localhost:3000` (the Docker build, kept explicit so the laptop fallback is on the list).

### Install on a phone (PWA)

The export carries a web app manifest and icons (`public/manifest.json`, `public/icon-*.png`, linked
from `public/index.html`; title, language and theme colour come from the `web` block of `app.json`).
Open the hosted URL in Chrome on Android, then menu → "Add to Home screen" / "Install app". It opens
full screen with its own icon. There is no service worker: the app needs the network to work.

## Database migrations

SQL lives in `supabase/migrations/`, applied in file-name order (`supabase db push`, or paste each
file into the SQL editor in order). Every file is idempotent. Round 3 adds:

| File | What it does |
|---|---|
| `20261209090000_0009_line_units.sql` | `close_bill` and `place_order` store `pcs` on lines of pack goods (was the pack's `g`/`ml`, which printed "1 g" on receipts); corrects existing lines. |
| `20261209100000_0010_stock.sql` | `adjust_stock(p_shop_product_id, p_delta, p_reason)`: owner-only RPC that receives (delta > 0) or corrects (delta < 0) stock and writes the `stock_movements` ledger; adds nullable telemetry columns to `voice_events`. |
| `20261209110000_0011_briefing.sql` | `sales_history` (daily units per shop and product) and `festivals` tables with RLS; seeds Pongal 14 Jan 2027; `get_briefing(p_shop_id)`: owner-only RPC returning yesterday's sales and bill count, out-of-stock and low-stock items, waiting orders, and festival flags (products that sold at least 2x in last year's festival window and are short now). |

Apply them in order (0009, 0010, 0011), then reload the demo data:

```bash
npm run seed -- --reset-demo    # needs SUPABASE_SERVICE_ROLE_KEY in .env.local
```

It wipes demo bills, orders and learned aliases, then restores:

- stock and prices: pack goods at 92-100% of MRP, loose goods within 5% of the going rate, all in
  whole rupees; jaggery deliberately low in Mylapore and T. Nagar;
- **simulated** sales history: daily units per product for the last 400 days, with a Pongal spike on
  10-16 January for jaggery, ghee, moong dal, raw rice, cashew, sugar and cooking oil (about 175,000
  rows, a minute or two);
- yesterday's history as closed bills, so the briefing has a "yesterday" to report.

Run it on the day of a demo: "yesterday" and the 400-day window are relative to the day it runs.
A plain `npm run seed` (no flag) keeps current stock and only tops up what is missing or out of date.

## What is real and what is simulated

Bills, stock movements, orders and prices are real rows written by the app. The **sales history
behind the briefing's festival line and yesterday's totals on a freshly seeded demo is simulated**
(`supabase/seed/history.ts`); the briefing card says so. Festival dates come from the `festivals`
table (Pongal, 14 January 2027).

## Environment variables

All are public (bundled into the web app) and protected by Supabase row-level security.

| Variable | Description |
|---|---|
| `EXPO_PUBLIC_SUPABASE_URL` | Supabase project URL, `https://<project-ref>.supabase.co` |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Supabase publishable key (`sb_publishable_...`) |
| `EXPO_PUBLIC_SUPABASE_REGION` | Region of the Supabase project, e.g. `ap-south-1` (Edge Functions are invoked here) |
| `EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX` | Demo owner login prefix: `<prefix>-<n>@annachikadai.test` (default `demo-owner`) |
| `EXPO_PUBLIC_DEMO_OWNER_PASSWORD` | Demo owner password (public by design) |

**AI keys are never in the app.** Speech-to-text (Sarvam AI) and the intent LLM (OpenRouter) are called
only from the `voice` Supabase Edge Function, whose keys are stored as Edge Function secrets.
The service-role key is used only by the seed script and integration tests, from a gitignored `.env.local`.

## Tech stack

- Expo (React Native + Expo Router, TypeScript), running on the web via react-native-web
- Supabase: Postgres with row-level security, Auth, Realtime, Edge Functions (Deno)
- Sarvam AI speech-to-text and OpenRouter LLM, behind the `voice` Edge Function
- zustand, zod, fuse.js; Vitest and Playwright for tests
- Docker: static export served by nginx
