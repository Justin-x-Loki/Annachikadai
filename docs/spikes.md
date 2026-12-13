# Wave 0 spike notes (30 Nov 2026)

Project `veggwicexklpikmnqfmi`, region **ap-south-1** (Mumbai). Scripts: `scripts/spike-realtime.ts` (the voice and LLM spike scripts were deleted in round 3: the `spike` request modes they used no longer exist in `voice`; see git history).

## Platform facts checked against current docs

- **Supabase changelog:** new `public` tables are no longer exposed to the Data API automatically, but **this project's default privileges still grant ALL (incl. TRUNCATE) to `anon` and `authenticated`** on new tables. Every migration that creates a table must `revoke all … from anon, authenticated` and grant only what the access model needs (done in 0001).
- Realtime schema is locked against changes; adding tables to the `supabase_realtime` publication is still allowed.
- Postgres 17.12, no `pg_uuidv7` → `private.uuid_v7()` (SQL function) is the PK default.
- **Expo SDK 58**, React Native 0.88, Expo Router 58. Root `app/` directory still works alongside `src/`.

## (a) Speech-to-text — Sarvam

- Endpoint `POST https://api.sarvam.ai/speech-to-text`, header `api-subscription-key`, multipart `file`, `model=saaras:v4`, `language_code=unknown` (auto-detect), `mode`.
- **Use `mode=translit`**: romanised output matches how aliases are written ("rendu kilo sakkarai"). `codemix` was similar on our test audio.
- `keyterms` (≤ 50) biases recognition toward brand names: send the shop's top brands.
- WAV 16 kHz mono accepted as-is. REST limit 30 s per request (we cap recording at 15 s).
- Latency (Sarvam call measured inside the function, warm): **165–600 ms**, longer clips slower.
- Test audio was Windows speech synthesis (English voice), so Tamil/Hindi words came back mangled: "randu kilo sakare", "Cota Surf", "Maggie", "Irika". **The matcher (1C) must tolerate phonetic variants**; the fuzzy layer and the LLM both handled them in the bench.
- Not yet done: real human speech from the browser recorder. Task 1D's dev page covers it, then the Wave 1 gate.

## (b) LLM — OpenRouter (user chose Haiku 5.5, fallback Gemini 3.8 Flash)

10 fixture utterances × 2 runs, called from the Edge Function, full mini-catalogue as candidates, 5 tools.

| Config | p50 | p90 | valid tool calls | correct* |
|---|---|---|---|---|
| `anthropic/claude-haiku-5.5`, reasoning `none` | 1527 ms | 2098 ms | 20/20 | 17/20 |
| `anthropic/claude-haiku-5.5`, reasoning `low` | **1265 ms** | 2448 ms | 20/20 | 18/20 |
| `google/gemini-3.8-flash`, reasoning `low` | 2216 ms | 2911 ms | 20/20 | 18/20 |

\* Each config "missed" "Fortune oil irukka?" twice by asking about both Fortune 1 L and 5 L. That's a reasonable answer when no size is spoken, so the test expectation was too strict; the effective scores are higher. Haiku `none` also once turned "Cota Surf" into a clarification instead of a guess.

Findings:
- **Use Haiku with `reasoning: { effort: "low" }`**, not `none`: with reasoning off it writes a text preamble before the tool calls, which is slower and less accurate.
- **Gemini 3.8 Flash requires reasoning** (`mandatory: true`, efforts high/medium/low only) and rejects `none`. OpenRouter's `models` fallback array sends one `reasoning` setting to every model, so **2A must do the fallback in code** (per-model params), not via `models`.
- LLM p50 (~1.27 s) is slightly above the 1.2 s stage budget; whole-pipeline p50 should still land ≈ 1.7–2.0 s, under the 2.5 s target. Levers for 3B: deterministic fast path, top-5 candidates instead of the whole catalogue, prompt caching, `tool_choice: "required"` if Haiku accepts it (would suppress text).
- `provider: { sort: "latency" }` works with both models.

## (c) Shared code in Deno, Metro and Vitest

- `supabase/functions/_shared/**` with explicit `.ts` imports and bare `zod` works in all three:
  - Metro: `app/index.tsx` imports `@shared/money.ts`; `expo export -p web` bundles it.
  - Vitest: `_shared/__tests__/money-upi.test.ts` (7 tests).
  - Deno: MCP `deploy_edge_function` with files named relative to `supabase/functions/` (`voice/index.ts`, `_shared/...`), `entrypoint_path: "voice/index.ts"`, `import_map_path: "deno.json"`. The deployed function reported `shared_import_ok: true`. **No CLI fallback needed.**
- Deploy note: the Wave 0 stub was deployed with a trimmed `_shared/contracts/types.ts` (runtime constants only, interfaces omitted). 2A must deploy the full files from the repo.

## (d) Realtime under RLS — closed at the Wave 1.1 gate

- `scripts/spike-realtime.ts` (test shop, one owner, two anonymous customers, writes as service role): **PASS**. Owner channel filtered `shop_id=eq.<id>` gets both orders + the `ready` update; each customer gets only their own order (insert + `ready`); customers get `shop_products` stock updates. Event latency ≈ 240–360 ms after the write.
- **Gotcha for 2E (`src/lib/realtime.ts`):** the channel's `SUBSCRIBED` status fires *before* the server attaches the postgres_changes listener; writes in that gap are silently lost (seen once: the owner channel missed everything). Wait for the `system` message `{ extension: 'postgres_changes', status: 'ok' }` before treating the channel as live, **and** refetch once after it, as the plan already requires.

## Wave 1.1 gate notes (30 Nov 2026)

- **Migrations 0002–0004 were run by the user in the dashboard SQL editor**, not through MCP `apply_migration` (the MCP server's destructive-statement confirmation came back declined from this client). They are live, but **the project's migration history lists only `0001_schema`**. The repo files use local timestamps `2026113009{30,31,32}00_*`. All are idempotent, so re-running them is harmless if the history is ever reconciled.
- Security advisor `0012 auth_allow_anonymous_sign_ins` (WARN on every table with a policy) is **by design**: customers are anonymous sign-ins (`authenticated` role). Owner-only tables (`bills`, `bill_items`, `stock_movements`) are still closed to them because `private.my_shop_id()` is null for customers (covered by `rls.test.ts`).
- Security advisor `auth_leaked_password_protection` (WARN): a dashboard Auth setting, not schema.
- Performance advisor: only `unused_index` INFO (no traffic yet).
- Matcher ↔ seed seam: plain "surf" / "surf excel" deliberately map to both the 500 g and 1 kg packs, so "Surf" yields two 0.70 candidates → "?" line + choice chips; "chhota Surf" → 500 g at 0.93.

## (e) Cold vs warm

- First call to a cold function: **~2.3 s** (health check). Warm round trip from Node in this region: **~100 ms**.
- Keep the function bundle small (no LLM SDK, plain `fetch`), as planned.

## Clean-up

Each script signs in anonymously, creating throwaway `auth.users` rows (ids are printed by each script). Delete them after spikes; they own no data.

## Wave 1.2 gate notes (30 Nov 2026) — closes spike (a), browser half

- **Real speech from the browser recorder → Sarvam works.** `/dev/voice` (Chrome desktop, localhost): 16 kHz mono WAV from the AudioWorklet recorder → `voice` stub `stt` spike mode → `saaras:v4`, `mode=translit`. Spoken *"arai kilo Surf Excel"* came back as **"Ara kilo Surfexcel."**, `language_code: ta-IN` (p = 0.945), **Sarvam 329 ms**, browser round trip 502 ms.
- Two new ASR spellings found and fixed in the language core (regression test in `lang.test.ts`):
  - `ara` = *arai* (0.5) — was parsed as an unknown word, so the line became 1 kg.
  - Joined brand words (`surfexcel`): `match.ts` now has a third, space-insensitive alias pass (phonetic key with spaces removed).
- **Mic start:** warm holds capture the full duration (2.0 s hold → 2.0 s WAV). The **first** hold after page load loses ~1 s while getUserMedia + the worklet open. **2B:** pre-warm the recorder when the counter screen mounts (permission already granted), so the first word of the day isn't clipped.
- **Metro platform files:** import platform-split modules **without** an extension (`./recorder`, `@/voice/tts`). `./recorder.ts` bypasses Metro's `.web.ts` resolution and silently loads the native stub (this broke the talk button until fixed; tsc can't catch it because both export the same names).
- **CORS:** the stub allows only `http://localhost:8081` / `127.0.0.1:8081`. When Expo falls back to 8082 (port busy), the preflight succeeds but the browser drops the POST → "Failed to send a request to the Edge Function". **2A:** allow any `http://localhost:<port>` / `127.0.0.1:<port>` in dev, plus the Vercel origin.
- **Login shell:** Try as owner (all 3 shops) lands on Counter, Try as customer lists the 3 shops and reads a catalogue under RLS, sessions survive reload, sign-out returns to login (checked with Playwright on installed Chrome; Playwright's own Chromium isn't downloaded here — use `channel: 'chrome'` or run `npx playwright install chromium` before 3A).
- Not yet checked: Chrome on Android (needs `chrome://inspect` port forwarding to keep `localhost`), Tamil/Hindi TTS voices (depend on the OS).
- Anonymous users created by builder and gate checks were deleted (service-role admin API, anonymous-only guard).

## Wave 2 gate notes (30 Nov 2026)

- **Migrations:** 0005, 0006, 0008 applied with MCP `apply_migration` (in the project history). **0007 (`place_order`) was run by the user in the dashboard SQL editor**: MCP declined it twice (it `truncate`s a temp table, which the tool treats as destructive). Repo file uses a local timestamp, `20261130122300_0007_order_fns.sql`. History gap now: 0002–0004 and 0007.
- **Gate walkthrough** (Chrome via Playwright, typed input path, hosted backend, `voice` v3):
  - Owner shop 1: "Bill 1, rendu kilo sakkarai, Fortune wala tel one litre" → Sugar 2 kg ₹88 + Fortune 1 L ₹169; "Bill 2, chhota Surf" → Surf 500 g; "Bill 1 close" (no LLM, fast path) → receipt + UPI QR → Cash → DB: bill paid, 2 stock movements, stock reduced. Bill 2 survives reload.
  - Customer shop 2: "Fortune oil irukka? How much?" → out of stock + 3 substitutes (Sundrop +₹7, Fortune Rice Bran +₹8, Dalda +₹8) → add substitute → order placed.
  - Owner inbox: order shown **1.2 s** after placing (no reload) → Ready → customer page ✓ Ready in **0.45 s** → pickup by code → Bill 1 → close (UPI) → customer page ✓ Completed live; stock reduced.
  - Voice round trips (typed): 2.0–3.2 s for LLM utterances, ~0.6 s for command-only (fast path). Wave 3 latency pass to measure properly.
- **Bugs found and fixed at the gate:**
  - Counter dropped every item of the first utterance when the reply landed before the catalogue loaded (items "unknown" → silently skipped). `counter.tsx` now waits for the catalogue before applying a reply.
  - Pack goods took the pack's unit as the line unit (Surf 500 g → "1 g"), and a spoken amount of a pack good ("500 gram Surf") became 500 packs; the customer cart ignored the spoken unit entirely. New `src/lib/lineQty.ts` (shared by bill + cart): packs are counted in `pcs`, spoken amounts become packs; loose goods convert g→kg.
  - Test cleanup leaked shops that had bills: deleting a shop cascades to `shop_products` before `bills`, and `bill_items → shop_products` is NO ACTION. `helpers.cleanup()` now deletes the test shops' bills/orders/movements first. Vitest hides console output of passing tests here, so cleanup warnings were invisible; 8 test shops from earlier runs remain (user to delete).
- **Open for Wave 3:**
  - DB-sourced lines still show the pack's unit ("Fortune 1 L … 1 l" on the receipt and on a picked-up order): `close_bill` / `place_order` snapshot `products.unit`. Fix with a migration storing `pcs` for non-loose products (and in `pickup_order`).
  - Substitutes are category-only (Dalda Vanaspati offered for sunflower oil).
  - `place_order` creates a temp table per call; rewrite with plain CTEs.
  - Not checked by the gate script: browser notification + spoken "order ready" (needs a real browser), live stock band on the customer screen, real microphone audio through the new pipeline, Chrome Android.
  - `scripts/llm-bench.ts` is stale (spike modes removed from `voice`). `VoiceResponse.stub` can be dropped from the contract.
  - Demo shops now contain gate bills/orders: run `npm run seed -- --reset-demo` before any demo.

## Round 3 migration notes (10 Dec 2026)

- **0010 (`stock`)** applied with MCP `apply_migration` (in the project history).
- **0009 (`line_units`) and 0011 (`briefing`) were run by the user in the dashboard SQL editor**: MCP declined them (0009 has backfill `UPDATE`s and `place_order`'s temp-table `truncate`; 0011 has `REVOKE` / `DROP POLICY IF EXISTS`). Repo files use local timestamps `20261209090000_0009_line_units.sql` and `20261209110000_0011_briefing.sql`. History gap now: 0002–0004, 0007, 0009, 0011.
- Checked after apply: `close_bill` / `place_order` snapshot `pcs` for pack goods, and no old bill or order lines are left with a pack unit; `adjust_stock` and the 6 voice telemetry columns are present; `sales_history` / `festivals` exist with RLS and their select policies, with Pongal 2027 seeded; `get_briefing` / `close_bill` are not executable by `anon`, and `anon` cannot read `sales_history`.
- **0012 (`set_price`)** applied with MCP `apply_migration` (in the project history). Owner-checked like `adjust_stock`; ₹1 to ₹1 lakh, never above the product's MRP. Checked from the Stock screen: ₹55 → ₹56 → back to ₹55 on Madhur Sugar 1 kg, and ₹99,999 refused with "price is above the MRP of ₹58".
- **0013 (`set_price_loose`)** applied with MCP `apply_migration`. The MRP cap now applies to packs only: most packs are priced ₹0 to ₹2 under MRP, so with the cap on every item the owner could barely change a price, and loose goods (no MRP in practice) could not be raised at all. The Stock screen shows "MRP ₹X" under each pack's price and refuses a higher price before calling the server.
- **0014 (`set_price_no_mrp`)** applied with MCP `apply_migration`: owner's decision to drop the MRP cap entirely. `set_price` now only checks ₹1 to ₹1 lakh; keeping packed goods at or under MRP is up to the owner. The Stock screen no longer shows or checks MRP.

## Round 4 migration notes (10–11 Dec 2026)

- **0015 to 0019 applied with MCP `apply_migration`, in order, all in the project history** (versions `20261210182542` 0015_shop_settings, `20261210182711` 0016_expiry, `20261210182752` 0017_create_product, `20261210182816` 0018_set_price_above_mrp, `20261210182951` 0019_gtin). None was declined. Before applying, 0014 was the latest in production. Repo files keep their own timestamps (`20261211090000`…`20261212090000`), so the hosted history versions differ from the file names, as for 0010 to 0014.
- **What each one does:**
  - **0015:** `shops.ui_language` (`ta` / `hi` / `en`, check constraint) and `shops.onboarded_at`, plus owner-only `update_shop_settings(language, upi, name)`.
  - **0016:** `shop_products.expires_on`, plus a trigger that clears it when stock reaches 0. Adds the 4-argument `adjust_stock` (returns `previous_expires_on`; the 3-argument form now calls it), `set_expiry`, `get_expiring`, and `expiring_count` / `expiring` in `get_briefing`.
  - **0017:** `create_product`, with a per-shop advisory lock against double submits.
  - **0018:** `set_price` result gains `above_mrp`; still no MRP cap.
  - **0019:** `products.gtin` (GS1 check-digit constraint, partial unique index). `create_product` is replaced by an 11-argument version whose `p_gtin` defaults to null, and the 10-argument one is dropped. Adds `set_product_gtin`.
- **Checked after each apply:** the md5 of every function body (`pg_proc.prosrc`) equals the body in the repo file, for all 14 functions created or replaced. Each one checked:
  - `security definer` and `search_path=''` on the public RPCs;
  - `anon` cannot execute any of them: `update_shop_settings`, `create_product` (only the 11-argument signature exists), `adjust_stock` (3- and 4-argument), `set_expiry`, `get_expiring`, `set_product_gtin`, `get_briefing`, `set_price`;
  - `authenticated` can execute them.
  - The private helpers are not executable by `anon`. `gtin_valid` / `normalize_gtin` are executable by `authenticated` / `service_role` for the check constraint.
- **Checked after all five:**
  - columns `shops.ui_language`, `shops.onboarded_at`, `shop_products.expires_on` and `products.gtin` exist;
  - the trigger `shop_products_clear_expiry`, the index `shop_products_shop_expires_idx`, the constraint `products_gtin_check` and the index `products_gtin_key` exist;
  - no product has a gtin;
  - `gtin_valid` accepts a valid EAN-13 and rejects a bad check digit, and `normalize_gtin` turns a 12-digit UPC-A into 13 digits;
  - `get_briefing` called as the Mylapore owner (simulated JWT claims, read-only transaction) returns the `expiring` key (empty before the reseed).
- **Order kept:** migrations first (0019 included), then the voice function, then the reseed.

## Owner Bills tab (2026-12-12)

- **0020 (`invoice_no`) was run by the user in the dashboard SQL editor**: MCP declined it (backfill `UPDATE`, `DROP TRIGGER IF EXISTS`, `REVOKE`). Repo file uses a local timestamp, `20261212100000_0020_invoice_no.sql`. Checked after: `bills.invoice_no` not null, trigger and `(shop_id, invoice_no)` unique index present, 135 existing bills numbered 1..n per shop with no gaps. History gap now: 0002–0004, 0007, 0009, 0011, 0020.
