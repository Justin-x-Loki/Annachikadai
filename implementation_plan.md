# Annachikadai — MVP Implementation Plan (Web)

| | |
|---|---|
| **Scope** | MVP: two features only, web target |
| **Source** | [PRD.md](PRD.md) + build brief |
| **Backend** | **Hosted Supabase project** `veggwicexklpikmnqfmi` (Postgres + RLS, Auth, Realtime, Edge Functions), driven through the **Supabase MCP server** ([.mcp.json](.mcp.json)). No local Supabase stack, no Docker |
| **Agent skills** | `supabase` and `supabase-postgres-best-practices` in [.claude/skills/](.claude/skills/). Every builder that touches the database or Supabase loads them first |
| **Speech / LLM** | Sarvam AI (speech-to-text) · **OpenRouter** (intent LLM) |
| **Execution model** | Waves. Each wave is orchestrated by **Opus**; tasks inside a wave are built **in parallel by Sonnet subagents at medium effort** |
| **Date** | 30 Nov 2026 |

---

## 1. What the MVP is (and is not)

### F1. Owner speaks the products (voice counter billing)
- Hold the talk button and speak: *"Bill 1, rendu kilo sakkarai, Fortune wala tel one litre… Bill 2, chhota Surf… Bill 1 close"*.
- Up to 5 open bills at once. **Sticky bill context**: after "Bill 1", utterances without a bill number go to Bill 1 (PRD OB-3).
- Each line uses the shop's own rate (OB-5). Running total shown in large type, short spoken echo: *"Bill 1, 3 items, ₹412"*.
- Voice corrections: remove item, change quantity, cancel bill. One-tap **undo** for the last action.
- Low confidence → best guess added with a **"?"** marker plus tappable choice chips (*"Surf 500 g / Surf 1 kg"*). The sale never stops (OB-9). Tapping a choice saves the phrase as a shop alias.
- **Close bill** → one DB transaction records bill, bill items, stock movements and decrements stock → receipt view + UPI QR (`upi://pay?pa=…&pn=…&am=…&cu=INR`) → mark paid: UPI / Cash / Credit.
- Typed-text box and catalogue search as the touch fallback (OB-15).

### F2. Customer prebooking (voice ask + takeaway order)
- Pick one of the 3 seeded shops.
- Ask by voice: *"Fortune oil irukka? How much?"* → hear and see live stock band and price.
- Out of stock → up to **3 in-stock substitutes** of similar size and price, with the price difference.
- Build a cart by voice or tap, see the total upfront, place the order, get a **4-digit order code**.
- Order status updates **live through Supabase Realtime**. When the owner marks it ready: browser notification + spoken message.

### Glue needed to close the loop (kept minimal)
- **Owner order inbox** (live): list incoming orders, tap **Ready**, enter or speak the code at pickup. This loads the order into a new bill, and closing that bill completes the order.
- **Demo login**: "Try as owner" / "Try as customer". No sign-up.

### Explicitly out of MVP
Morning briefing, festivals, suppliers, purchase orders, voice reorder, stock-in, supplier mode, Android APK, Bluetooth printing, offline sync to the server, unknown/provisional items (J6), quick-sale, discounts, credit ledger (Credit is only a payment-mode label), GST, payment gateway.

> **Offline note:** open bills are persisted to `localStorage`, so a refresh or a short network drop never loses a bill in progress. Closing a bill needs the network. Full offline sync is post-MVP.

---

## 2. Key technical decisions

| Area | Decision | Why |
|---|---|---|
| App | **Expo (latest SDK) + Expo Router + TypeScript**, run on web via `react-native-web`, `web.output: "single"` (SPA). Dev server: `npx expo start --web` on localhost, talking straight to the hosted Supabase project | Same codebase compiles to Android later. Platform-specific code lives in `*.web.ts` files with `*.native.ts` stubs |
| Web hosting | Static export (`npx expo export -p web` → `dist/`) on **Vercel** as a static site (any static host works) | Supabase doesn't host web front-ends |
| Backend environment | **The user's hosted Supabase project is the only backend**, for development, tests and the demo. All backend work goes through the **Supabase MCP server**: `execute_sql` (iterate), `apply_migration` (commit), `list_migrations`, `get_advisors` (security/performance lint), `deploy_edge_function`, `get_logs`, `generate_typescript_types`, `get_project_url`, `get_publishable_keys`, `search_docs`. The CLI (`npx supabase`) is only a fallback for function deploys | No local stack to maintain |
| Database | **Supabase Postgres**, imperative SQL migrations. Builders iterate with MCP `execute_sql`; the orchestrator commits each file once with MCP `apply_migration` at the gate. Migrations are **forward-only and idempotent** (`create … if not exists`, `create or replace function`, `drop policy if exists` before `create policy`). **Never mix** MCP `apply_migration` with CLI `db push`: one history only | Several builders test against one shared database; idempotent SQL can be re-run safely (see §3). Follows the `supabase` skill's imperative-migration workflow |
| Data API exposure | Every new `public` table gets explicit `grant select/insert/update/delete … to authenticated` only where the access model needs it, **always together with RLS**. Nothing is granted to `anon` (anonymous sign-ins use the `authenticated` role) | New tables may not be auto-exposed by the project's Data API settings (`supabase` skill, principle 4) |
| Auth | **Supabase Auth.** "Try as owner" signs in with a seeded demo owner account (one per shop; demo credentials are public by design). "Try as customer" uses **anonymous sign-in**, and a trigger creates a `profiles` row with `role = customer`. Owner role and shop come **only from `raw_app_meta_data`** (set by the seed with the service-role key), **never from `user_metadata`**, which any user can set, including at anonymous sign-in | No sign-up. Every customer tester gets their own orders. Prevents an anonymous user from making themselves an owner |
| Row-level security | RLS on every table. Policies use `to authenticated` **plus** an ownership predicate (never `auth.role()`, never `to authenticated` alone), with `(select auth.uid())` for performance. UPDATE policies have both `using` and `with check`. Authorization data lives in `profiles(user_id, role, shop_id)`, read through helpers `private.my_shop_id()`, `private.is_owner()` (`security definer`, `stable`, `set search_path = ''`) in a **non-exposed `private` schema**. Customers can read shop catalogues and only their own orders | RLS per shop, as briefed, following the skill's security checklist |
| Server logic | **Two kinds, both on Supabase:** (1) **Edge Function `voice`** (Deno) for STT + LLM + validation; (2) **Postgres functions (RPC)** for every write that must be atomic: `close_bill`, `mark_bill_paid`, `place_order`, `mark_order_ready`, `pickup_order`, `upsert_alias`, plus `get_substitutes` for reads. Read-only RPCs are `security invoker`. Write RPCs must stop clients forging totals or stock, so they are `security definer` and **hardened**: `set search_path = ''`, an explicit `auth.uid()` + role + shop check as the first statement, `revoke execute … from public, anon`, `grant execute … to authenticated`. `get_advisors` must come back clean for them | Edge Functions hold the third-party keys. Transactions belong in the database, where they're atomic with no extra network hop. A `security definer` function in `public` is callable by everyone by default, hence the hardening |
| Realtime | **Supabase Realtime `postgres_changes`** on `customer_orders` (owner inbox filtered by `shop_id`; customer order page filtered by `id`) and `shop_products` (live stock on the customer's shop screen). Tables added to the `supabase_realtime` publication. RLS applies to what each subscriber receives | Replaces polling |
| Keys | Only the Supabase **URL + publishable key** are in the app (the orchestrator fetches both with MCP `get_project_url` / `get_publishable_keys`). They are public by design and protected by RLS. **Sarvam and OpenRouter keys are Edge Function secrets, which you enter in the dashboard** (Edge Functions → Secrets), so agents never see them. The service-role key is used only by the seed script and integration tests, from a gitignored `.env.local` | "No API keys in the app" |
| Shared code | Pure TS in `supabase/functions/_shared/` (contracts, language core, voice logic). The app imports it through the tsconfig path alias `@shared/*`. Imports use **explicit `.ts` extensions** (`allowImportingTsExtensions`) and **bare package specifiers** (`zod`, `fuse.js`) mapped to `npm:` in `supabase/functions/deno.json` and installed in `node_modules` for Metro and Vitest | One source of truth that runs in Deno, Metro and Vitest. Proven in the Wave 0 spike |
| Speech-to-text | **Sarvam AI** speech-to-text REST, called only from the `voice` Edge Function. Browser records **16 kHz mono WAV** (AudioWorklet → WAV encoder) | WAV avoids codec-support guesswork. Exact model and params are confirmed in the Wave 0 spike |
| Intent LLM | **OpenRouter** chat completions (`POST https://openrouter.ai/api/v1/chat/completions`) called with plain `fetch` from the Edge Function (no SDK, so a smaller bundle and faster cold start). OpenAI-style **function tools, one per intent**, `tool_choice: "auto"`, `strict` JSON schemas where the chosen model supports them. Model from secret `LLM_MODEL`, fallback from `LLM_FALLBACK_MODELS`. **The fallback is done in code** (retry with the next model and its own params), not via OpenRouter's `models` array, because Gemini requires reasoning and rejects `effort: "none"` (Wave 0 spike). Provider routing `sort: "latency"`. Reasoning `effort: "low"` for both (Haiku with `none` was slower and less accurate in the bench). Use the model's prompt caching where OpenRouter supports it for that provider; per-request catalogue candidates go at the end of the prompt | The LLM only *proposes* intents; zod + code validate everything. **Model chosen by the user (30 Nov 2026):** `LLM_MODEL = anthropic/claude-haiku-5.5` ($0.10 / $0.50 per M tokens), `LLM_FALLBACK_MODELS = google/gemini-3.8-flash` ($0.83 / $4.13). The Wave 0 bench verifies both rather than choosing |
| Region | Edge Function invoked with `region` set to the region of your Supabase project (recorded in Wave 0) so it runs next to the DB | Latency |
| Text-to-speech | Browser `speechSynthesis`, voice picked by language (`ta-IN` → `hi-IN` → `en-IN`) | Free, on-device. If no Tamil voice exists, fall back to `en-IN` and always show the text |
| Client state | `zustand` + `persist` (localStorage) for open bills and cart | Bills survive refresh |
| Matching | Own normaliser + alias exact/prefix lookup + `fuse.js` token similarity, constrained by unit and size | Catalogue-constrained resolution is the main accuracy lever (PRD §9) |
| QR | `react-native-qrcode-svg` + `react-native-svg` | Works on web and native |
| Tests | `vitest` for unit tests (pure, no network). Integration tests for RLS and RPCs run **against the hosted project** inside a disposable **test shop** with throwaway users, deleted in `afterAll`. `@playwright/test` for web end-to-end against the local dev server + hosted backend | No local DB; test data never touches the 3 demo shops |

### 2.1 Voice pipeline (one call: `supabase.functions.invoke('voice')`)

```
browser: hold → record WAV → release
   │  { audio(base64) | text, mode: owner|customer, shop_id, context: {active_bill, open_bills, cart} }
   │  Authorization: user's Supabase JWT (function verifies it)
   ▼
Edge Function `voice`  (Supabase client created with the caller's JWT → RLS applies)
 1. STT (Sarvam)  ─┐   run in parallel
 2. load catalogue ┘   (module-scope cache per shop, 60 s TTL)
 3. normalise numbers/sizes  (rendu=2, do=2, aadha kilo=0.5 kg, chhota=smallest pack)
 4. segment utterance  ("Bill 1", "close", item chunks)
 5. fuzzy-match each segment → top-5 candidates with scores
 6. LLM via OpenRouter (function tools) → proposed intents referencing candidate IDs only
 7. validate (zod + "product_id ∈ candidates" + qty > 0 + bill_no 1–5)
 8. customer query_stock → rpc get_substitutes (read only)
 9. insert voice_events (non-blocking, EdgeRuntime.waitUntil)
   ▼
{ transcript, intents[], echo_text, resolved?, timings }
   ▼
client: show lines → speak echo → apply to local bill/cart (undo-able)
```

- **The `voice` function never writes billing data.** Writes only happen through the RPC functions (`close_bill`, `place_order`, `upsert_alias`, …).
- `text` in place of `audio` skips STT. It powers the typed fallback **and** end-to-end tests.
- Latency budget (first line on screen ≤ 2.5 s after release): STT ≤ 1.0 s, match ≤ 50 ms, LLM ≤ 1.2 s, function overhead + network/UI ≤ 0.25 s. Wave 3 measures this and adds a **deterministic fast path** that skips the LLM when every segment has a high-confidence alias hit and an explicit quantity.

### 2.2 MVP intents

| Intent | Mode | Payload (zod, in `_shared/contracts/intents.ts`) |
|---|---|---|
| `switch_bill` | owner | `{ bill_no: 1..5 }` |
| `add_items` | both | `{ bill_no?, items: [{ shop_product_id, qty, unit, spoken, confidence }] }` (in customer mode it adds to the cart) |
| `remove_item` | both | `{ bill_no?, target: shop_product_id \| "last" }` |
| `set_qty` | both | `{ bill_no?, shop_product_id, qty }` |
| `close_bill` | owner | `{ bill_no? }` |
| `cancel_bill` | owner | `{ bill_no }` *(an addition to the brief's list: PRD OB-7 "Bill 2 cancel")* |
| `mark_order_ready` | owner | `{ order_code }` |
| `query_stock` | customer | `{ shop_product_ids[] }` |
| `place_order` | customer | `{}` (opens the confirm sheet with the total; never auto-submits) |
| `ask_clarification` | both | `{ question, options: [{ shop_product_id, label }], spoken_phrase, then: add_items \| set_qty }` |

Confidence rule: below 0.75 → the line is added with a "?" marker and choice chips. If there is no usable guess at all → `ask_clarification` only.

### 2.3 Data model (MVP subset)

`profiles` (user_id → auth.users, role owner/customer, shop_id, display_name), `shops` (incl. `upi_vpa`, `is_test` flag), `products`, `shop_products` (price, stock, reorder_level), `aliases` (phrase, language, product_id, shop_id nullable = global), `bills` (client_bill_id unique for idempotency, bill_no, status, total, payment_mode, order_id nullable), `bill_items`, `stock_movements` (every stock change), `customer_orders` (customer_id → profiles, order_code, status: placed → ready → completed / cancelled), `customer_order_items`, `voice_events` (transcript, intents JSON, confidence, correction, latency_ms, model).

Deferred tables: `purchase_orders`, `suppliers`, `festivals`.

### 2.4 Repository layout

```
app/                         Expo Router screens
  _layout.tsx  index.tsx     login: Try as owner / Try as customer
  owner/_layout.tsx  owner/counter.tsx  owner/orders.tsx
  customer/index.tsx  customer/shop/[shopId].tsx  customer/order/[orderId].tsx
src/
  lib/supabase.ts            supabase-js client (URL + publishable key from EXPO_PUBLIC_*)
  lib/db.ts                  typed wrappers for table reads + RPC calls
  lib/realtime.ts            useOrderChannel / useShopOrders / useStockChannel hooks
  lib/database.types.ts      generated (MCP generate_typescript_types)
  ui/                        theme, BigButton, BillBadge, LineItemRow, ChoiceChips, MoneyText, Toast
  voice/                     recorder.web.ts  recorder.native.ts  tts.web.ts  tts.native.ts  TalkButton.tsx
  session/sessionStore.ts
  owner/                     billStore.ts  applyIntents.ts  echo.ts  CloseBillSheet.tsx
  customer/                  cartStore.ts  AnswerCard.tsx
supabase/
  config.toml
  migrations/pending/        builders write here: 0001_schema.sql  0002_auth_profiles.sql  0003_rls.sql
                             0004_realtime.sql  0005_voice_fns.sql  0006_bill_fns.sql  0007_order_fns.sql  0008_inbox_fns.sql
  migrations/                committed: <version>_<name>.sql, moved here by the orchestrator after apply_migration,
                             with <version> taken from list_migrations so the repo matches the remote history
  functions/
    deno.json                import map: bare specifiers → npm:
    _shared/                 pure TS, imported by the app (@shared/*) AND by Edge Functions
      contracts/  types.ts  intents.ts  rpc.ts  voice.ts
      money.ts  upi.ts
      lang/  numbers.ts  normalise.ts  segment.ts  match.ts  fastpath.ts  __tests__/  __fixtures__/
      voice/  stt.ts  llm.ts  tools.ts  prompt.ts  validate.ts  catalogue-cache.ts  echo-text.ts  __tests__/
    voice/index.ts           thin Deno.serve handler
  seed/                      shops.ts  products.ts  aliases.ts  stock.ts
tests/integration/           helpers.ts (test shop + throwaway users)  rls.test.ts  bills.test.ts  orders.test.ts
scripts/                     seed.ts  smoke.ts  latency.ts  llm-bench.ts
e2e/                         *.spec.ts  fixtures/audio/*.wav
docs/                        spikes.md  latency.md  demo-script.md
.mcp.json                    Supabase MCP server (project-scoped)
.claude/skills/              supabase, supabase-postgres-best-practices
.env                         EXPO_PUBLIC_* (public)
.env.local                   SUPABASE_SERVICE_ROLE_KEY (gitignored, seed + integration tests only)
```

---

## 3. Orchestration protocol (applies to every wave)

**Roles**
- **Opus orchestrator**: owns contracts, `package.json`, `deno.json`, config files, migration numbering, **MCP `apply_migration`**, and the wave gate. Spawns subagents, reviews their diffs, fixes integration seams, commits.
- **Sonnet builders**: spawned with the Agent tool, `model: "sonnet"`, `effort: "medium"`, all tasks of a wave in **one message** so they run in parallel. They inherit the session's Supabase MCP tools and project skills.

**Working against one shared hosted project**
- Builders who write SQL keep it in `supabase/migrations/pending/<their file>.sql` and run **only that file** while they work, with MCP `execute_sql` (no history entry, so they can iterate). Because every migration is idempotent, re-running it is safe.
- Builders **never** call `apply_migration`, `create_branch`, `reset_branch`, project-level account tools, or deploy a function they don't own. At the gate the orchestrator calls `apply_migration` once per pending file, in number order, then moves each file to `supabase/migrations/<version>_<name>.sql`.
- Integration tests create their own **test shop** (`is_test = true`) and throwaway users, and delete them afterwards. Nothing touches the 3 demo shops.
- Only one task per wave deploys the `voice` function (2A in Wave 2, 3B in Wave 3), with MCP `deploy_edge_function` (include the `_shared` files it imports). Everyone else calls the deployed function, or the Wave 0 stub that returns canned responses matching the contract.

**Rules for builders (put these in every brief)**
1. Touch **only** the files listed under *Owns* for your task. You may read anything.
2. **Never edit** `package.json`, lockfiles, `tsconfig*.json` (incl. `tsconfig.node.json`), `app.json`, `vercel.json`, `supabase/config.toml`, `supabase/functions/deno.json`, any `.env*` file, or anything in `_shared/contracts/`. Only create the migration file number assigned to you. If you need a new dependency, a contract change or another migration, stop and report it. Don't work around it.
3. Load the `supabase` skill before any Supabase work, and `supabase-postgres-best-practices` before writing SQL; follow their security checklist. SQL must be idempotent. Run it only with MCP `execute_sql`, and only your own pending file. Never call `apply_migration` or branch/account tools, and never deploy someone else's function. Run MCP `get_advisors` (security + performance) on your changes before reporting done.
4. Code in `_shared/` must run in Deno, Metro **and** Vitest: explicit `.ts` import extensions, bare package specifiers only (no `npm:`/`jsr:`/`Deno.*` in `_shared`), no React Native imports. **Exception in app code:** import platform-split modules **without** an extension (`@/voice/recorder`, `@/voice/tts`). `./recorder.ts` bypasses Metro's `.web.ts` resolution and silently loads the native stub; `tsc` can't catch it.
5. Code against the contracts. Where a dependency from a sibling task is not ready yet, use a local mock that satisfies the contract and mark it `// MOCK: remove in wave N`.
6. Done means: UI tasks also load their screens in `npx expo start --web` (Playwright with `channel: 'chrome'` is fine) and stop the server afterwards (a leftover server on 8081 pushes the next one to 8082). `npm run typecheck` passes, your tests pass (`npx vitest run <your paths>`), your SQL runs twice in a row without error, `get_advisors` shows no new security warnings, integration tests clean up after themselves, and no `TODO` remains without an owner.
7. Final report: files changed, tests added, SQL run, advisor results, assumptions made, contract issues found, anything mocked.

**Brief template (orchestrator fills one per task)**
```
Task <id>: <title>
Context: Annachikadai MVP, web-first Expo + hosted Supabase (Postgres/RLS, Auth, Realtime, Edge Functions)
via the Supabase MCP server, Sarvam STT, OpenRouter LLM. Read implementation_plan.md §1–3 and the contracts in
supabase/functions/_shared/contracts/. Load the supabase skill (and supabase-postgres-best-practices for SQL).
Goal: <one paragraph>
Owns: <exact file list, incl. assigned migration number if any>
Reads (don't edit): <files>
Depends on (may be mocked): <tasks>
Acceptance: <bullet list from this plan>
Rules: <the 7 rules above>
```

**Wave gate (orchestrator, after all builders report)**
1. MCP `apply_migration` for each pending file in number order → `list_migrations` → move files to `supabase/migrations/<version>_<name>.sql`. `npm run seed` re-runs cleanly.
2. MCP `get_advisors` (security and performance): no unresolved security findings.
3. `npm run typecheck && npm run lint && npm test && npm run test:int` all green.
4. Confirm the wave's function deploy (MCP `list_edge_functions`, `get_logs` for errors) and regenerate DB types (MCP `generate_typescript_types` → `src/lib/database.types.ts`).
5. Review each diff against the task acceptance list. Remove `MOCK` markers for tasks now delivered.
6. Fix seams yourself (small) or re-brief the same agent with SendMessage (larger).
7. Manual check of that wave's demo point (below) in `npx expo start --web` against the hosted project.
8. `git commit -m "wave N: …"`. Do not start the next wave until the gate passes.

---

## 4. Prerequisites

**Already done by you:** Supabase project `veggwicexklpikmnqfmi` · Sarvam API key · OpenRouter API key · Supabase MCP configured in [.mcp.json](.mcp.json) · Supabase agent skills installed in [.claude/skills/](.claude/skills/).

**Still needed before Wave 0**
| Item | Where it goes |
|---|---|
| **Authenticate the Supabase MCP server**: reload the session, open `/mcp`, pick `supabase`, finish the OAuth login in the browser | Unlocks every MCP tool for the orchestrator and builders |
| **Edge Function secrets** in the dashboard (Edge Functions → Secrets): `SARVAM_API_KEY`, `OPENROUTER_API_KEY` (done), plus `LLM_MODEL = anthropic/claude-haiku-5.5` and `LLM_FALLBACK_MODELS = google/gemini-3.8-flash` | Read by the `voice` function. Agents never see the values |
| **Service-role key** (dashboard → Project Settings → API keys) in a gitignored `.env.local` as `SUPABASE_SERVICE_ROLE_KEY` | Seed script (creates demo owner users) and integration tests only |
| **Auth → enable anonymous sign-ins**; Site URL `http://localhost:8081` (plus the Vercel URL later) | Dashboard setting |
| Node 20+, Git | Local machine |
| Vercel account | Static hosting (Wave 3) |

No Docker, Supabase local stack, CLI login or database password is needed. The orchestrator gets the project URL, region and publishable key through MCP.

**Env files**
- `.env` (public, committed as `.env.example`, filled by the orchestrator from MCP): `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` (publishable key), `EXPO_PUBLIC_SUPABASE_REGION`, `EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX`, `EXPO_PUBLIC_DEMO_OWNER_PASSWORD`.
- `.env.local` (gitignored, filled by you): `SUPABASE_SERVICE_ROLE_KEY`.

> **MCP scope:** the pasted config enables every feature group, including `account` (can create projects) and `branching` (paid branches). The plan forbids builders from using those tools. If you'd rather remove the risk entirely, drop `account` and `branching` from the `features=` list in `.mcp.json`.

---

## 5. Waves

```
Wave 0  Foundations, contracts, spikes (Opus solo)            ─┐
Wave 1.1 Backend & pure code: 1A 1B 1C (3 Sonnet in parallel) │  each wave gated
Wave 1.2 Client: 1D 1E                  (2 Sonnet in parallel)  │
Wave 2  The two features end-to-end    (5 Sonnet in parallel)  │
Wave 3  Integration, latency, deploy   (3 Sonnet in parallel)  │
Wave 4  Acceptance & demo              (Opus solo)            ─┘
```

Migration numbers are **pre-assigned** (see §2.4) so parallel builders never collide.

---

### Wave 0 — Foundations, contracts & spikes (Opus orchestrator, sequential, no subagents)

The contracts must be frozen before anything runs in parallel, so Opus does this wave itself.

| Step | Work | Output |
|---|---|---|
| 0.1 | `git init`, `.gitignore` (incl. `.env.local`). Confirm the MCP connection: `get_project_url`, `get_publishable_keys`, `list_tables`; fill `.env`. Read the Supabase changelog for breaking changes (per the `supabase` skill). Scaffold Expo (TypeScript, Expo Router), web SPA output. ESLint, Prettier, Vitest, Playwright config. `supabase/` folder with `functions/` and `migrations/pending/`. Scripts: `web`, `typecheck`, `lint`, `test`, `test:int`, `e2e`, `seed`, `latency`, `llm:bench` | Placeholder at `localhost:8081`, MCP verified |
| 0.2 | **Install every dependency the plan needs now, with pinned versions** (the skill requires pinning and a committed lockfile), so builders never touch `package.json`: `expo-router`, `react-native-web`, `react-dom`, `@supabase/supabase-js`, `zustand`, `zod`, `fuse.js`, `react-native-svg`, `react-native-qrcode-svg`, `dotenv`, `vitest`, `@playwright/test`, `tsx`. Write `supabase/functions/deno.json` import map with matching `npm:` versions | Lockfile committed |
| 0.3 | tsconfig: `@shared/*` → `supabase/functions/_shared/*`, `allowImportingTsExtensions`. Exclude `supabase/functions/*/index.ts` from the app's tsconfig (Deno globals) | Shared code resolves in Metro, Vitest and Deno |
| 0.4 | `_shared/contracts/types.ts`: Shop, Product, ShopProduct, Alias, CatalogueItem (joined view the matcher uses), Profile, Bill, BillLine, CustomerOrder, PaymentMode, Language | Contract |
| 0.5 | `_shared/contracts/intents.ts` + `voice.ts`: zod schemas + TS types for §2.2 intents, `VoiceRequest`, `VoiceResponse` | Contract |
| 0.6 | `_shared/contracts/rpc.ts`: argument and return types for every RPC (`close_bill`, `mark_bill_paid`, `place_order`, `mark_order_ready`, `pickup_order`, `upsert_alias`, `get_substitutes`). `_shared/money.ts` (integer paise everywhere), `_shared/upi.ts` (`buildUpiUri({vpa, name, amountPaise, note})`) | Contract |
| 0.7 | Store and component interfaces as stubs with signatures only: `billStore` (`applyIntents`, `undo`, `loadOrderIntoNewBill(order)`, `closeBill(billNo)`), `cartStore`, `CloseBillSheetProps`, `TalkButtonProps` (`onAudio(wav: Blob)`, `onText?`), realtime hook signatures in `src/lib/realtime.ts` | Signatures that compile |
| 0.8 | `0001_schema.sql` (idempotent): full MVP schema (§2.3) with FKs, indexes (`aliases(shop_id, phrase)`, `shop_products(shop_id)`, `customer_orders(shop_id, order_code, status)`, plus an index on every FK column), `numeric` for quantities, `int` paise for money, `create schema if not exists private`, **RLS enabled on every table from the start** (deny-all until 0003 adds policies). Iterate with `execute_sql`, then `apply_migration`, `get_advisors`. `src/lib/supabase.ts` client. Generate types | Schema live on the hosted project |
| 0.9 | Deploy a **`voice` stub** with MCP `deploy_edge_function` (JWT verification on) that returns canned responses matching `VoiceResponse`, so Wave 1–2 UI work has something real to call. It also reports whether `SARVAM_API_KEY` and `OPENROUTER_API_KEY` are set (true/false only, never the values). If MCP deploy can't bundle the `_shared` imports, fall back to `npx supabase functions deploy voice --use-api` with a scoped access token and note it in `docs/spikes.md` | Stub live, secrets confirmed present |
| 0.10 | **Spikes, findings in `docs/spikes.md`:** (a) record WAV in the browser → deployed function → Sarvam; confirm endpoint, model, `language_code` auto-detect and code-mixed output, measure latency. (b) **OpenRouter model check** (`scripts/llm-bench.ts`): 10 fixture utterances × the 2 chosen models (`anthropic/claude-haiku-5.5` primary, `google/gemini-3.8-flash` fallback) with function tools, measuring p50 latency from the Edge Function, valid tool-call rate and correctness. If Haiku misses the 1.2 s LLM budget or is weak on code-mixed phrases, **report to the user** (next step up: `anthropic/claude-sonnet-5.5`); the model is the user's call. (c) A `_shared` module imported by both the app and the deployed function. (d) A Realtime `postgres_changes` subscription from the web app receives an update under RLS. (e) Cold vs warm start of the function. Adjust contracts if anything surprises | Risks retired early; chosen models verified |

**Gate / demo point:** `npx expo start --web` shows a placeholder, the schema is on the hosted project, the `voice` stub answers from the browser, `npm run typecheck` is green, the spike notes are written and the Haiku / Gemini check is recorded.

---

### Wave 1 — Core building blocks (two parts, each gated)

Wave 1 runs in two parts so the client is built on a live, tested backend instead of mocks:

- **Wave 1.1 — Backend & pure code** (3 Sonnet builders in parallel): **1A** auth/RLS/Realtime, **1B** seed data, **1C** language core. None of them touches app code.
- **Wave 1.2 — Client** (2 Sonnet builders in parallel, starts only after the 1.1 gate passes): **1D** voice I/O, **1E** app shell & UI kit. 1E signs in against the real policies and the seeded demo owners; 1D's dev page calls the stub with a real JWT.

#### Wave 1.1 — Backend & pure code (3 Sonnet builders in parallel)

| Task | Owns | Goal and acceptance |
|---|---|---|
| **1A. Auth, RLS & Realtime setup** | `supabase/migrations/pending/0002_auth_profiles.sql`, `0003_rls.sql`, `0004_realtime.sql`, `tests/integration/helpers.ts`, `tests/integration/rls.test.ts` | Trigger on `auth.users` insert that fills `profiles` (the table already exists from 0001): **everyone gets `role = customer` unless `raw_app_meta_data` says owner** (with a shop). 0001 revoked all table privileges from `anon`/`authenticated`; 0003 grants back only what each policy needs, to `authenticated`. Never read `raw_user_meta_data` for role or shop: anonymous sign-in lets the caller set it. Helpers `private.my_shop_id()`, `private.is_owner()`, `private.my_profile_id()` (`security definer`, `stable`, `set search_path = ''`, in the non-exposed `private` schema). Grants per §2 "Data API exposure" (nothing to `anon`). RLS policies `to authenticated` with ownership predicates and `(select auth.uid())`: owners read/write only their shop's rows; customers read `shops`, `products`, `shop_products`, global + shop `aliases`, and only their own `customer_orders` / items; `voice_events` insert-only for the caller; `profiles` readable only by its owner and not updatable by clients (role can't be self-escalated). UPDATE policies have `using` + `with check`. Direct inserts into `bills`, `stock_movements`, `customer_orders` are **denied**; those writes happen only through RPCs. Add `customer_orders` and `shop_products` to the `supabase_realtime` publication (guarded so re-running doesn't fail). `helpers.ts`: create/delete a test shop + throwaway owner (app_metadata) and customer users via the service-role key. **Tests:** shop A's owner can't read shop B's bills or orders; customer X can't read customer Y's orders; direct insert into `bills` fails; an anonymous sign-in with `options.data = {role: "owner", shop_id}` still ends up a customer; a customer can't update their own `profiles.role`. `get_advisors` clean |
| **1B. Seed data** | `supabase/seed/*.ts`, `scripts/seed.ts`, `supabase/seed/__tests__/seed.test.ts` | `scripts/seed.ts` uses the service-role key (`SUPABASE_SERVICE_ROLE_KEY` from `.env.local`, an `sb_secret_` key): creates **3 demo owner auth users** (one per shop, `<EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX>-<n>@annachikadai.test` / `EXPO_PUBLIC_DEMO_OWNER_PASSWORD`, `email_confirm: true`, with `app_metadata: {role: owner, shop_id}` set through the admin API, never `user_metadata`) and **upserts their `profiles` rows itself**, so the seed works whether or not 1A's trigger is in place yet. It upserts 3 Chennai shops (e.g. Mylapore, T. Nagar, Velachery, each with `upi_vpa`), ~150 realistic products (staples, oil, pulses, spices, snacks, dairy, detergents, personal care) with brand, pack size, unit, MRP and category. Per-shop rates about ±5% of MRP. Stock deliberately **zero for a few hero items** in some shops (e.g. Fortune 1 L out in shop 2, so the substitute demo works). **300+ aliases** in English, Tamil (romanised) and Hindi, which must include "Fortune wala tel", "chhota Surf", "laal Parle", "rendu kilo sakkarai", "do kilo cheeni". Idempotent, and a `--reset-demo` flag restores demo stock and clears demo bills/orders before a demo. Never touches `is_test` shops. **Test (pure, no network):** counts, every alias resolves to a product, the required phrases are present |
| **1C. Language core** | `supabase/functions/_shared/lang/**` | `numbers.ts`: English/Tamil/Hindi number words (one/onnu/ek, rendu/do, moonu/teen, naalu/chaar, anju/paanch…, das/pathu), fractions (aadha/arai = 0.5, dedh = 1.5, paav/kaal = 0.25, dhai = 2.5), digits. `normalise.ts`: lowercase, strip fillers, units (kilo/kg/kilo-gram, gram, litre/liter, ml, packet/paaket, dabba) → canonical, sizes (chhota/chinna = smallest, bada/periya = largest). `segment.ts`: split into bill commands (`Bill 1`, `bill rendu`, `close`, `cancel`, `<4 digits> ready`) and item chunks. `match.ts`: `matchSegment(segment, catalogue, shopAliases) → Candidate[]` (exact alias → prefix alias → fuse.js on name/brand; filtered and boosted by unit and size; "chhota" picks the smallest in-stock pack). **Tests: ≥ 15 on mixed-language transcripts** against an in-folder fixture catalogue, covering at least: "Bill 1, rendu kilo sakkarai, Fortune wala tel one litre", "chhota Surf", "laal Parle chaar", "do kilo cheeni", "aadha kilo dal", "Bill 2 close", "teen Maggi aur ek Amul doodh", "Fortune oil irukka", a Tamil-Hindi-English mix, and an ambiguous Surf (500 g vs 1 kg) that yields 2 close candidates. Also cover the **ASR-mangled spellings** Sarvam produced in the Wave 0 spike ("randu kilo sakare", "Cota Surf", "Maggie", "Amul dud") resolving to the right products (see `docs/spikes.md`) |

**Gate / demo point (Wave 1.1):**
1. MCP `apply_migration` for 0002, 0003, 0004 in order → `list_migrations` → move files to `supabase/migrations/<version>_<name>.sql`. Regenerate `src/lib/database.types.ts`.
2. `npm run seed` populates the hosted project; running it a second time changes nothing. The 3 demo owners can sign in.
3. `get_advisors` security: no warnings; the "RLS enabled, no policy" notices are gone.
4. `npm test` (≥ 15 language tests + seed tests) and `npm run test:int` (RLS tests) green; no test shops or users left behind.
5. Close Wave 0 spike (d): run `scripts/spike-realtime.ts`, adapted to `customer_orders`, and confirm a customer receives only their own order events. Record the result in `docs/spikes.md`.
6. Commit `wave 1.1: …`.

#### Wave 1.2 — Client (2 Sonnet builders in parallel)

| Task | Owns | Goal and acceptance |
|---|---|---|
| **1D. Voice I/O (web)** | `src/voice/**`, `app/dev/voice.tsx` | `recorder.web.ts`: `getUserMedia` → AudioWorklet → 16 kHz mono PCM → WAV Blob. Start and stop under 100 ms, max 15 s, permission-denied state. `tts.web.ts`: `speak(text, lang)` with voice fallback, cancels previous speech. `TalkButton.tsx`: huge hold-to-talk button (pointer down/up/cancel, plus **space-bar hold** on desktop), states idle → listening (level meter) → thinking → done/error. Native stubs throw `NotImplemented`. A dev page records, plays back, sends to the `voice` stub and speaks the reply. **Manual check:** works in Chrome desktop and Chrome Android |
| **1E. App shell & UI kit** | `src/ui/**`, `src/session/**`, `src/lib/db.ts`, `app/_layout.tsx`, `app/index.tsx`, `app/owner/_layout.tsx`, `app/customer/index.tsx` (shop picker), placeholder screens for the other routes | Theme: base font ≥ 22 px, totals ≥ 48 px, high contrast, 5 bill colours **always paired with a big number** (PRD §8). Components: BigButton, BillBadge, LineItemRow (with "?" state), ChoiceChips, MoneyText (₹ with Indian grouping), Toast. Login screen: **Try as owner** → pick a shop → `signInWithPassword` with that shop's demo owner; **Try as customer** → `signInAnonymously`. Session store loads the `profiles` row and routes by role; sign-out button. `src/lib/db.ts`: typed reads (shops excluding `is_test`, catalogue join) and thin typed wrappers for every RPC in `contracts/rpc.ts`. Owner layout with two tabs: Counter / Orders. Customer shop picker lists the 3 shops |

**Wave 1.2 status (30 Nov 2026): gate passed on Chrome desktop, committed `19d8219`.** Real speech → Sarvam returned "Ara kilo Surfexcel." (ta-IN, 329 ms), which added `ara` = 0.5 and a space-insensitive alias pass to the language core. Still open, not blocking Wave 2: Chrome Android (use `chrome://inspect` port forwarding so the phone stays on `localhost`), Tamil/Hindi TTS voices. Details in `docs/spikes.md`.

**Gate / demo point (Wave 1.2):** `npm run typecheck && npm run lint && npm test` green. In `npx expo start --web`: **Try as owner** (each of the 3 shops) and **Try as customer** land on the right shell; sign-out works. The dev voice page records real speech in Chrome, round-trips to the stub with the user's JWT, and speaks the reply; the recorded WAV also goes through the stub's `stt` spike mode to Sarvam (closes the browser half of Wave 0 spike a). Commit `wave 1.2: …`.

---

### Wave 2 — The two features end-to-end (5 Sonnet builders in parallel)

| Task | Owns | Goal and acceptance |
|---|---|---|
| **2A. Voice Edge Function** | `supabase/functions/voice/index.ts`, `supabase/functions/_shared/voice/**`, `supabase/migrations/pending/0005_voice_fns.sql` | Replace the stub with the pipeline in §2.1. The handler creates a Supabase client with the caller's `Authorization` header, so catalogue reads and the `voice_events` insert go through RLS. CORS: allow any `http://localhost:<port>` / `http://127.0.0.1:<port>` (Expo falls back to 8082 when 8081 is busy, and a rejected origin shows up only as "Failed to send a request to the Edge Function") plus the future Vercel origin. STT and catalogue load run in parallel. `llm.ts`: OpenRouter `fetch` with a timeout, `LLM_MODEL` + `LLM_FALLBACK_MODELS`, low-latency provider routing, one retry on a malformed tool call. `tools.ts`: one function tool per intent, JSON schemas generated from the zod contracts. `prompt.ts`: grammar "<target> <action> <details>", sticky-bill rule, "only use candidate IDs", few-shot examples in Tamil/Hindi/English; stable part first, candidates last. `validate.ts` drops or downgrades anything invalid (unknown ID, qty ≤ 0, bill_no out of range, unparseable arguments) into `ask_clarification`. Migration 0005: `get_substitutes(shop_product_id)` (`security invoker`; same category, in stock, pack size within ±50%, price within ±30%, sorted by closeness, max 3) and `upsert_alias(phrase, language, product_id)` (hardened `security definer`, owner only, own shop). `echo_text` built in the user's language. `voice_events` insert via `EdgeRuntime.waitUntil`, including the model actually used. Response includes `timings` per stage. Deploys `voice` itself with MCP `deploy_edge_function` (the only Wave 2 task allowed to) and checks `get_logs` for runtime errors. **Tests (Vitest, no network):** validate unit tests; LLM parsing tests use recorded OpenRouter fixture responses |
| **2B. Owner counter screen** | `src/owner/billStore.ts`, `src/owner/applyIntents.ts`, `src/owner/echo.ts`, `app/owner/counter.tsx`, `src/owner/__tests__/**` | `applyIntents(state, intents)` is a **pure reducer** (sticky active bill, max 5 bills, merge duplicate lines, remove "last", set qty, cancel). Undo stack per action batch. Persisted with zustand to localStorage. Screen: bill tabs 1–5 with colour + number, active bill large, lines with qty/rate/amount, live total, the TalkButton docked at the bottom, choice chips for "?" lines (tap → replace line + `rpc upsert_alias`), a typed fallback box (sends `text` to `voice`), catalogue search fallback, Undo button. **Pre-warm the recorder when the screen mounts** if mic permission is already granted (the first hold otherwise loses ~1 s while the mic opens; Wave 1.2 gate). Calls `supabase.functions.invoke('voice', { body, region })`. Flow: release → show transcript → render lines → `tts.speak(echo_text)`. `close_bill` opens `CloseBillSheet` (from 2C). **Tests:** ≥ 10 reducer tests, including the "Bill 1 … Bill 2 … Bill 1 close" sequence |
| **2C. Bill close & payment** | `supabase/migrations/pending/0006_bill_fns.sql`, `src/owner/CloseBillSheet.tsx`, `tests/integration/bills.test.ts` | `close_bill(p_client_bill_id, p_bill_no, p_lines jsonb, p_order_id)`: plpgsql, hardened `security definer` (§2: `search_path = ''`, `private.is_owner()` + shop check first, execute revoked from `public`/`anon`), **one transaction**: re-price from `shop_products` (DB is the source of truth), insert bill + bill_items, insert a `stock_movements` row per line (−qty, type `sale`), update `shop_products.stock` (row-locked `for update`), and if `p_order_id` is set mark the order `completed`. Idempotent on `client_bill_id` (a retry returns the same bill). `mark_bill_paid(p_bill_id, p_mode)`. Sheet: receipt (shop name, lines, total, time), UPI QR from `buildUpiUri` with the shop's `upi_vpa`, buttons **UPI / Cash / Credit**, Share receipt (Web Share API, falling back to copy text). **Test (in the test shop):** stock is reduced exactly once under a double submit; another shop's owner can't close against this shop |
| **2D. Customer prebooking** | `src/customer/**`, `app/customer/shop/[shopId].tsx`, `app/customer/order/[orderId].tsx`, `supabase/migrations/pending/0007_order_fns.sql` (`place_order` as a hardened `security definer`), `tests/integration/orders.test.ts` (place-order `describe` block) | Shop screen: TalkButton + text box. `query_stock` → AnswerCard: name, price, stock band ("In stock" / "Few left" / "Out of stock", never an exact count, per CM-3), substitutes with ± price, "Add" buttons. **Live stock** via `useStockChannel(shopId)`. Cart (zustand persisted) with voice add/remove/set qty, total always visible. Place order → confirm sheet → `rpc place_order(shop_id, items)`: validates stock, re-prices, generates a **4-digit code** unique among the shop's active orders, status `placed`. Order page: giant code, item list, total, status timeline, **live via `useOrderChannel(orderId)`**. On `ready` → `Notification` API (permission asked at order time) + `tts.speak("Your order 4821 is ready")` |
| **2E. Owner order inbox** | `supabase/migrations/pending/0008_inbox_fns.sql` (hardened `security definer` RPCs), `app/owner/orders.tsx`, `src/lib/realtime.ts` (hook bodies), `tests/integration/orders.test.ts` (inbox `describe` block) | Implement the realtime hooks (`useShopOrders`, `useOrderChannel`, `useStockChannel`) with subscribe/cleanup, plus refetch on subscribe, reconnect and window focus. Inbox: **Realtime on `customer_orders` filtered by `shop_id`**; new orders appear instantly with a sound. Migration 0008: `mark_order_ready(p_order_code)`, `pickup_order(p_code)` (returns the order with items, owner only, own shop). **Ready** button (and the `mark_order_ready` intent via the counter's TalkButton: "4821 ready"). Pickup: enter or speak the code → `rpc pickup_order` → `billStore.loadOrderIntoNewBill(order)` → navigate to Counter with that bill active. Closing it (2C) marks the order completed |

**Wave 2 status (30 Nov 2026): gate passed** on the hosted project (typed-input path in Chrome): two bills + close + cash, customer out-of-stock → substitute → order, inbox live → ready live → pickup → close → completed live. 0007 was applied from the dashboard. `orders.test.ts` (2D) and `inbox.test.ts` (2E) ended up as separate files. Details and the Wave 3 follow-ups in `docs/spikes.md`.

> 2D and 2E share `orders.test.ts`. 2D writes the file with its `describe` block first; 2E adds a separate `describe` block. The orchestrator merges at the gate if both create it.

**Gate / demo point (hosted project, real keys):**
1. Owner: say *"Bill 1, rendu kilo sakkarai, Fortune wala tel one litre"* → 2 lines + spoken echo; *"Bill 2, chhota Surf"* → Bill 2 active; *"Bill 1 close"* → receipt + QR → Cash → stock reduced in the DB.
2. Customer (shop 2, second browser): *"Fortune oil irukka?"* → out of stock + substitutes → add substitute → place order → code shown.
3. Owner inbox: the order appears instantly → Ready → the customer page notifies within ~1 s → owner enters the code → bill loads → close → order completed, and the customer's stock view updates live.

---

### Wave 3 — Integration, latency, deploy (3 Sonnet builders in parallel)

| Task | Owns | Goal and acceptance |
|---|---|---|
| **3A. End-to-end tests** | `e2e/**`, `e2e/fixtures/audio/*.wav` | Playwright on Chromium against `npx expo start --web` + the hosted backend (Playwright's own Chromium isn't downloaded on this machine: run `npx playwright install chromium` or use `channel: 'chrome'`). Runs in the **test shop** (global setup creates it and its users; teardown deletes them). Mostly the `text` input path (deterministic). **One** real-audio test uses Chromium's `--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<wav>`. Two browser contexts (owner + customer) for the Realtime flows. Specs: (1) two bills at once + close + pay; (2) correction and undo; (3) clarification chip saves an alias, and the same phrase then resolves directly; (4) customer out-of-stock → substitute → order; (5) order appears in the owner inbox without reload → ready → customer notified → pickup by code → close → order completed and stock reduced |
| **3B. Latency pass** | `scripts/latency.ts`, `docs/latency.md`, and edits limited to `supabase/functions/voice/index.ts`, `_shared/voice/catalogue-cache.ts`, `_shared/voice/llm.ts`, `_shared/voice/prompt.ts`, `_shared/lang/fastpath.ts` | `timings` per stage in the response + `Server-Timing` header. Script replays 30 fixture utterances (text + audio) against the deployed function and reports p50/p95 per stage, cold vs warm. Optimisations: module-scope catalogue cache, prompt caching where the chosen model supports it, trim the prompt, invoke in the project's region, **deterministic fast path** (skip the LLM when all segments are high-confidence alias hits with explicit quantities), client shows the transcript as soon as it's known. **Target: release → first line ≤ 2.5 s at p50.** If it's still missed, write up options for the user (e.g. a faster model on OpenRouter, or a broader fast path). Model choice is the user's call, not the builder's. Deploys `voice` with MCP `deploy_edge_function` (the only Wave 3 task allowed to) |
| **3C. Deploy, README, demo script** | `README.md`, `docs/demo-script.md`, `scripts/smoke.ts`, `.env.example`, `vercel.json` | Vercel static project (`npx expo export -p web`, output `dist`, SPA rewrite), `EXPO_PUBLIC_*` env vars, deploy. Add the Vercel URL to the function's CORS list (hand the change to 3B or the orchestrator) and to Supabase Auth's site/redirect URLs. `smoke.ts` runs against production: owner sign-in → catalogue → voice(text) → anonymous customer → `place_order` → Realtime event received → ready → pickup → `close_bill`, in the test shop, cleaning up afterwards. README: what it is, architecture diagram, setup against a hosted project (MCP + skills, no Docker), env files, dashboard secrets, scripts, tests, known limits. **2-minute MVP demo script:** two bills at once, a customer order with a substitute, pickup by order code. Each step lists the exact phrase to say and the expected screen; starts with `npm run seed -- --reset-demo` |

**Gate / demo point:** e2e suite green. `smoke.ts` green against the Vercel URL. The latency report is written.

---

### Wave 4 — Acceptance & demo (Opus orchestrator)

Reset the demo data, then run the checklist below on the **Vercel URL** in Chrome on an Android phone and on a laptop (owner on one device, customer on the other). Rehearse the demo script once end to end. Fix or log anything that fails. Tag `v0.1-mvp`.

---

## 6. MVP acceptance checklist

**F1. Owner billing**
- [ ] Hold-to-talk works on Chrome (desktop + Android), with space-bar hold on desktop
- [ ] "Bill 1 … Bill 2 … Bill 1 close" across utterances routes items to the right bills; sticky bill works
- [ ] Mixed-language items resolve: "Fortune wala tel", "chhota Surf", "laal Parle", "rendu kilo sakkarai", "do kilo cheeni"
- [ ] Shop rates used (not MRP); total correct in paise
- [ ] Low confidence → "?" line + chips; tapping a chip saves an alias and the phrase resolves directly next time
- [ ] Remove / set qty / cancel by voice; Undo button reverts the last action
- [ ] Close → one transaction (bill, items, movements, stock); double submit doesn't double-decrement
- [ ] Receipt + UPI QR with the exact amount; mark paid UPI / Cash / Credit
- [ ] Typed fallback and catalogue search work with no microphone
- [ ] Open bills survive a page refresh
- [ ] First line on screen ≤ 2.5 s after release (p50, measured)

**F2. Customer prebooking**
- [ ] "Fortune oil irukka? How much?" → spoken + shown price and stock band
- [ ] Out of stock → ≤ 3 in-stock substitutes of similar size and price, with the price difference
- [ ] Voice/tap cart, total upfront, order placed with a unique 4-digit code
- [ ] Owner inbox shows the new order **without reload** (Realtime, ≤ 2 s)
- [ ] Ready → customer notified (notification + voice) **without reload** (Realtime, ≤ 2 s)
- [ ] Pickup by code loads the order into a bill; closing completes the order and reduces stock; the customer's stock view updates live

**Engineering**
- [ ] ≥ 10 parser tests on mixed-language transcripts (plan: ≥ 15) + reducer + RPC + RLS tests green
- [ ] Only the Supabase URL + publishable key in the client bundle; `grep` the `dist/` output finds no Sarvam, OpenRouter or service-role key
- [ ] RLS: an owner can't read another shop's bills or orders; a customer can't read another customer's orders; direct table writes to `bills` / `customer_orders` / `stock_movements` are denied
- [ ] Every utterance logged in `voice_events` with transcript, intents, confidence, latency, model
- [ ] No test data left in the hosted project after test runs; demo shops reset cleanly
- [ ] Repo has migrations, seed script, README, demo script; deployed on Supabase (DB + Edge Function) + Vercel (static web)

---

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Sarvam rejects the audio format or is slow | Wave 0 spike settles the format and params before any building. WAV 16 kHz mono is the safe default |
| End-to-end latency over 2.5 s | Parallel STT + catalogue load, model picked by measured latency in the Wave 0 bench, low-latency provider routing, prompt caching where supported, function invoked next to the DB, fast path that skips the LLM |
| OpenRouter model returns malformed or missing tool calls | Model chosen on valid-tool-call rate in the bench; zod validation; one retry; fallback model list; anything still invalid becomes `ask_clarification` |
| OpenRouter or upstream provider outage | `LLM_FALLBACK_MODELS` via OpenRouter's `models` list; the typed/tap fallback still works, and the fast path handles common utterances without the LLM |
| One shared hosted database for all builders | Idempotent SQL; builders `execute_sql` only their own pending file; only the orchestrator calls `apply_migration`; tests use a disposable test shop; `seed --reset-demo` restores demo data |
| A bad migration on the hosted project | Forward-only fixes (new idempotent migration), never edit an applied file; take a dashboard backup before Wave 1 and before Wave 4 |
| Migration history drifts between repo and project | One tool only (`apply_migration`, never CLI `db push`); committed file names use the version from `list_migrations` |
| Privilege escalation through Auth metadata | Role and shop read only from `app_metadata`; profiles not client-updatable; a test signs in anonymously with forged `user_metadata` and must stay a customer |
| MCP not authenticated, or a builder calls an account/branch tool | OAuth login before Wave 0; briefs forbid account/branch tools; optionally remove `account` and `branching` from `.mcp.json` |
| Edge Function cold starts | No LLM SDK (plain `fetch`), small bundle; measure cold vs warm in Wave 0 and Wave 3 |
| Sharing TS between Deno and Metro | Explicit `.ts` extensions, bare specifiers via `deno.json` import map, no Deno/RN APIs in `_shared`; proven in the Wave 0 spike before anyone builds on it |
| LLM invents product IDs or quantities | Only candidate IDs are offered. Tool schemas + zod + DB re-pricing inside the RPC. Invalid output becomes `ask_clarification` |
| `security definer` RPCs bypass RLS and are public by default | Only write RPCs are `security definer`; each sets `search_path = ''`, checks `auth.uid()` + role + shop first, revokes execute from `public`/`anon`, has a cross-shop integration test, and passes `get_advisors` |
| Realtime misses an event (tab asleep, reconnect) | Hooks refetch on subscribe, reconnect and window focus |
| No Tamil voice in the browser's TTS | Voice fallback chain; the echo is always shown as text too |
| Microphone needs a secure context | localhost and Vercel HTTPS are both fine; documented in the README |
| Parallel builders editing the same files | Strict file ownership, pre-assigned migration numbers, `package.json`/`deno.json`/contracts frozen by Opus, one function deployer per wave, mocks against contracts |

---

## 8. After the MVP (not planned here)

Android build from the same Expo codebase (swap the `*.native.ts` recorder/TTS stubs for `expo-audio` + `expo-speech`, use `@supabase/supabase-js` with AsyncStorage session storage, EAS build to APK), offline bill queue with sync, unknown items (J6), morning briefing, festivals, supplier mode and voice reorder, stock-in, push notifications, supplier demo login, a separate Supabase dev project or branch once the team grows.
