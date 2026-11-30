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
