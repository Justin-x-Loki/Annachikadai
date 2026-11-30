# Wave 0 spike notes (30 Nov 2026)

Project `veggwicexklpikmnqfmi`, region **ap-south-1** (Mumbai). Scripts: `scripts/spike-voice.ts`, `scripts/llm-bench.ts`, `scripts/spike-realtime.ts`.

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
