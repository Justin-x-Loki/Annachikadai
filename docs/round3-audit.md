# Annachikadai: Round 3 audit and 5-day plan

Audited: `/home/claude/repo/src` at `697c260` (main), on 8 Dec 2026. Finale: Sunday 13 Dec 2026.

**How this was checked.** I read the code (not just the docs), ran `npm ci`, `npm run typecheck`, `npm run lint`, `npm test` and a static web export, and ran the real language core (`segmentUtterance` + `matchSegment`) against the seeded Mylapore catalogue with the phrases you saw fail. I also prototyped the proposed transcript pre-normaliser outside the repo and re-ran the same phrases through it.

**What was not checked.** The hosted Supabase project is unreachable from here, so nothing was run against live Sarvam, OpenRouter, Realtime or the deployed `voice` function. Integration tests (`npm run test:int`, 43 tests, need the service-role key) were not run. The deployed function may differ from the repo (`docs/spikes.md` says several migrations and deploys were done by hand). Anything marked "likely" below is inferred from code, not observed.

---

## 1. Snapshot

**Stack.** Expo SDK 58 / React Native 0.88 / React 19 with Expo Router, running on web through react-native-web (static SPA export, nginx in Docker). Supabase: Postgres 17 with RLS, Auth (password demo owners, anonymous customers), Realtime, one Deno Edge Function (`voice`). Sarvam `saaras:v4` speech-to-text, OpenRouter LLM (default `anthropic/claude-haiku-5.5`, code-level fallback list). zustand, zod 4, fuse.js. Vitest (unit + integration projects), Playwright configured.

**Size (own code, lines, rough).**

| Area | Lines | Of which tests/fixtures |
|---|---|---|
| `app/` (9 route files) | 2,625 | 0 |
| `src/` (client libs, UI kit, voice I/O) | 5,196 (696 are generated `database.types.ts`) | 534 |
| `supabase/functions/` (voice pipeline, lang core, contracts) | 3,960 | 902 |
| `supabase/migrations/` (8 SQL files) | 1,059 | 0 |
| `supabase/seed/` | 781 | 151 |
| `scripts/` | 636 | 0 |
| `tests/integration/` | 979 | all |
| **Total** | **~15,200** | |

Seed data: 160 products (66 brands), 860 aliases (all romanised), 3 Chennai shops with 147 to 151 stocked rows each.

**Check results.**

| Command | Result |
|---|---|
| `npm ci` | OK |
| `npm run typecheck` | Pass (both tsconfigs) |
| `npm run lint` | Pass, no warnings |
| `npm test` | 12 files, 123 tests, all pass (2.5 s) |
| `npx expo export -p web` (to a temp dir) | OK, 2.3 MB, 1.1 MB entry bundle |
| `npm run test:int` | Not run (needs hosted project) |
| `npm run e2e` | Would find nothing: `e2e/` holds only 5 WAV fixtures, no spec files |
| `npm run latency` | Broken: `scripts/latency.ts` does not exist |

**Overall health.**

- The core is sound and better engineered than most hackathon code: typed contracts shared by Deno/Metro/Vitest, the LLM only proposes and code validates every id, writes go through hardened `security definer` RPCs, `close_bill` is idempotent and re-prices from the DB.
- It is one day of work (all 9 commits are dated 30 Nov). Wave 3 of the plan (e2e tests, deterministic fast path, latency pass, hosted deploy, demo script) was never done, and three npm scripts point at things that do not exist.
- The voice path has no defence between Sarvam and the matcher. Every failure you saw on camera reproduces deterministically with typed text, so they are fixable in code and testable without audio.
- Voice-first is true for adding items and switching/closing bills, but confirming the close, choosing payment, pickup, fixing a "?" line and everything on the Orders tab need taps. A judge testing "truly voice-first" will find this in a minute.
- None of the seven deck "NEXT" items exist in the repo in any form (no supplier table, no briefing, no sales-history query, no service worker, native recorder is a stub that throws).

---

## 2. Feature inventory

Status key: **Working** = implemented end to end in code (live behaviour per `docs/spikes.md` gate notes, not re-verified here). **Partial** = works with gaps listed. **Stub** = placeholder. **Missing** = not in repo.

### Owner

| Feature | Status | Where | Notes |
|---|---|---|---|
| Demo owner login (3 shops) | Working | `app/index.tsx`, `src/session/store.ts:104` | Password is public by design, so anyone with the URL can bill as the owner. |
| Voice counter, hold-to-talk + space bar | Working | `src/voice/TalkButton.tsx`, `recorder.web.ts` | Web only. Mic pre-warm, level meter, 15 s cap, typed fallback. Ignores presses while "Thinking". |
| Up to 5 open bills, sticky bill | Working | `src/owner/applyIntents.ts`, `billStore.ts` | Persisted to `localStorage`, undo stack. Store is not scoped per shop (bug 3.3). |
| Switch bill by voice | Partial | `lang/segment.ts:88-102` | Works for "Bill 2 / two / do / rendu". Fails for "Bill to/too/tu/for/won" (bug 3.1). |
| Add items by voice (qty, unit, size) | Partial | `lang/*`, `voice/pipeline.ts` | Good on clean romanised text; no native script, weak on glued or mangled words. |
| Remove / change qty by voice | Working (LLM-dependent) | `voice/prompt.ts:28-33`, `applyIntents.ts:163-193` | No deterministic path; relies on the LLM picking a line id. |
| "?" line + choice chips, learns shop alias | Working | `counter.tsx:153-162`, `0005_voice_fns.sql` | Tap only. Learned phrase is whatever the LLM put in `spoken`. |
| Close bill by voice | Partial | `segment.ts:38-49`, `CloseBillSheet.tsx` | Voice only opens the review sheet. "Close bill" and the payment mode are taps; the talk button is behind the modal. |
| UPI QR with exact amount | Working | `_shared/upi.ts`, `CloseBillSheet.tsx:204-215` | No payment confirmation; owner taps UPI/Cash/Credit. |
| Share receipt | Working | `CloseBillSheet.tsx:126-150` | `navigator.share` or clipboard. Receipt shows wrong units for pack goods (bug 3.5). |
| Stock decrement on close | Working | `0006_bill_fns.sql:139-150` | Ledger row per line; stock may go negative by design. |
| Stock receipt / adjustment | Missing | schema allows `receipt`, `adjustment` types | No RPC, no UI, no voice intent. Only the seed writes stock. |
| Visible stock count (owner) | Missing | | Owner never sees a number anywhere. |
| Orders inbox, live | Working | `app/owner/orders.tsx`, `src/lib/realtime.ts` | Beep + highlight on new order. |
| Mark ready by voice | Partial | `segment.ts:71-87` | Only from the Counter tab, only when the code arrives as one 4-digit token (bug 3.2). |
| Pickup by code | Partial | `orders.tsx:124-138` | Typed only. No voice intent exists. Throws when 5 bills exist (bug 3.3). |
| Morning briefing, festival warnings, end-of-day totals | Missing | | No query over `bills` or `stock_movements` anywhere in the client. |
| Supplier reorder / supplier mode | Missing | | No tables, no role (`profiles.role` is `owner` or `customer` only). |
| Receipt printing | Missing | | |

### Customer

| Feature | Status | Where | Notes |
|---|---|---|---|
| Anonymous sign-in | Working | `session/store.ts:108-118` | |
| "Nearby" shops | Partial | `app/customer/index.tsx`, `db.ts:listShops` | A name-sorted list of the 3 seeded shops. No location, no distance. The deck should not say "nearby". |
| Voice stock and price query | Working | `pipeline.ts:103-139`, `AnswerCard.tsx` | Re-reads fresh stock, answers with band + price, spoken in ta/hi/en. |
| Substitutes when out of stock | Partial | `0005_voice_fns.sql:10-62` | Same category, pack within 50%, price within 30%. Category-only, so vanaspati is offered for sunflower oil. |
| Cart by voice or tap, voice "place order" opens confirm | Working | `cartStore.ts`, `shop/[shopId].tsx:99-118` | Confirm is a tap, deliberately. |
| Takeaway order with 4-digit code | Working | `0007_order_fns.sql` | Stock checked but not reserved. |
| Order status live, "ready" notification + speech | Working | `order/[orderId].tsx:88-97` | Spoken in English only. No "my orders" list: leave the page and the code is gone. |
| Stock band (In stock / Few left / Out) | Working | `_shared/stock.ts`, `realtime.ts:useStockChannel` | The exact count is still readable by any customer through the API (security 6.4). |

### Voice pipeline and language core

| Feature | Status | Where | Notes |
|---|---|---|---|
| Sarvam STT | Working | `voice/stt.ts` | `mode=translit`, `language_code=unknown`, keyterms = first 50 brands and only on a warm isolate. |
| Segmenter (commands + item chunks) | Partial | `lang/segment.ts` | Solid for digits and the listed number words; brittle on homophones and spoken digit strings. |
| Normaliser (numbers, units, sizes, fillers) | Partial | `lang/normalise.ts`, `numbers.ts` | ta/hi/en romanised. Indic script passes through untouched and matches nothing. |
| Matcher (alias exact/phonetic/compact, prefix, fuzzy) | Partial | `lang/match.ts` | Good calibration; no tolerance for a glued leading word or a number word fused to the product. |
| LLM intent proposal + validation | Working | `voice/llm.ts`, `validate.ts` | Model fallback in code, one retry on malformed calls. |
| Deterministic fast path | Partial | `pipeline.ts:214` | Only when the utterance has no item at all ("Bill 1 close"). Any item costs an LLM round trip. |
| Localised echo text | Partial | `voice/echo-text.ts`, `src/owner/echo.ts` | Server builds ta/hi/en; the owner counter overrides it with an English string and reads it with the detected-language voice. |
| Telemetry (`voice_events`) | Partial | `voice/index.ts:87-92` | Insert-only, nobody can read it from the app, `correction` is never written. |

### Data, realtime, offline, deploy

| Feature | Status | Where | Notes |
|---|---|---|---|
| Schema, RLS, RPC hardening | Working | `supabase/migrations/*` | Migration history on the hosted project is out of step with the repo (0002-0004, 0007 run by hand). |
| Seed + `--reset-demo` | Working | `scripts/seed.ts` | 39% of rows are priced above MRP (bug 3.6). |
| Realtime (orders, stock) | Working | `src/lib/realtime.ts` | Handles the subscribe gap, refetches on focus. |
| Offline | Stub | `billStore.ts` | Open bills survive a refresh. No service worker, no queue; voice and close both need the network. |
| Docker | Working | `Dockerfile`, `docker-compose.yml`, `nginx.conf` | Export verified here. Serves `localhost:3000`, which is also the only origin CORS allows. |
| Hosted deploy | Missing | | No Vercel config, no URL in the README. CORS allows only localhost unless `ALLOWED_ORIGINS` is set. |
| Android APK | Missing | `recorder.native.ts`, `tts.native.ts` | Both throw `NotImplemented`; `counter.tsx:57` calls `createTts()` on mount, so a native build crashes on the counter. |
| e2e tests, latency script, LLM bench | Stub | `e2e/`, `package.json:15-18` | Fixtures only; `latency` script missing; `llm-bench.ts` is stale per the gate notes. |

---

## 3. Bugs and risks, ranked by impact on a live demo

### 3.1 "Bill to / too / for / won" loses the bill switch and can add a wrong item

`supabase/functions/_shared/lang/segment.ts:56-63` and `:88-102`.

`billNumber()` accepts only digits and the words in `numbers.ts`. When Sarvam writes "Bill to", `tryBill` falls through to `return { len: 1, command: null }` (the "lone bill is noise" rule), drops "bill", and the leftover word becomes an item chunk. Reproduced:

| Transcript | What the code produces |
|---|---|
| `Bill to chhota Surf` | no switch; item "to chhota Surf" (size word still found, so Surf lands on the wrong bill) |
| `Bill too, chhota surf` | no switch; item "too" with candidates Toor Dal 0.66, Colgate 0.64 |
| `Bill for, oru Parle-G` | no switch; item "for" with candidate Fortune Oil 0.68 |
| `Bill to close` | closes the active bill, not Bill 2 |
| `Bill won, rendu kilo sakkarai` | no switch; item "won" |

The second and third rows are the dangerous ones: the LLM is handed a plausible candidate for a word that was never a product.

Fix (S, 1 h): a homophone map applied only in the slot directly after "bill" (and optional "number"): `to/too/tu/tow → 2`, `won/van → 1`, `for/fore → 4`, `free/tree → 3`. Prototype verified on all five rows. Also send "Bill" plus the number words as Sarvam keyterms.

### 3.2 "Order ____ ready" works only when the code is one 4-digit token; pickup by voice does not exist

`segment.ts:71-87`: both branches require `/^\d{4}$/` on a single token.

| Transcript | Result |
|---|---|
| `Order 4821 ready`, `4821 ready`, `Order 4,821 ready.` | OK |
| `order 4 8 2 1 ready` | item, qty 4, candidates Aachi powders |
| `Order four eight two one ready` | same |
| `order 48 21 ready` | item, qty 48 |
| `order 4821 is ready` | item "order" + item qty **4821** |
| `Order 4821 redy` | same |
| `pickup 4821`, `4821 pickup`, `4821` | item with qty **4821** |

People read a code digit by digit, so the spaced forms are the normal case. Three more causes stack on top:

- No pickup intent exists anywhere: not in `contracts/intents.ts`, `tools.ts`, the prompt, or `applyIntents.ts`. Voice pickup was never built.
- `app/owner/orders.tsx` has no `TalkButton`. Voice works only on the Counter tab, so standing on the Orders screen and speaking does nothing.
- A bare number becomes an item quantity. Nothing caps it, so "4821" can reach the LLM as "4821 of something".

Fix (M, 4-5 h):
1. Join digit runs before segmenting (spoken or numeric, total 4 digits) when next to order/ready/pickup words. Prototype verified.
2. Extend `READY_WORDS` (`redy`, `rdy`, `ready pannu`), allow "is"/"hai" between code and ready word.
3. New command `order_pickup` ("4821 pickup", "pickup 4821", "bill 4821", "order 4821 kudunga") → new intent `pickup_order` → client calls `pickupOrder` then `loadOrderIntoNewBill`.
4. Put the talk dock on the Orders tab (move it into `app/owner/_layout.tsx` so one button serves both tabs).
5. Reject item quantities above a sane cap (say 200) in `validate.ts` and turn them into a clarification.

### 3.3 "All 5 bills are open…" on pickup

`src/owner/billStore.ts:99-102`, `src/owner/applyIntents.ts:46-48`, `app/owner/counter.tsx:213-216`, `billStore.ts:157`.

Four things combine:
- A bill exists as soon as it is named. Saying "Bill 3" or tapping an empty badge (`counter.tsx:215` sends `switch_bill`) creates an empty bill that never goes away on its own.
- `lowestFreeBillNo` treats an empty bill as occupied.
- The store key `annachikadai.owner.bills.v1` is one per browser, not per shop or user, and sign-out does not clear it. Bills from earlier takes, and from other demo shops, are still there. Bills from another shop also cannot be closed (`close_bill` raises "unknown product for this shop").
- `orders.tsx:128` calls the RPC first and discovers there is no slot afterwards.

Fix (S, 1.5 h): treat a bill with zero lines as free (reuse it); check for a slot before calling the RPC and say which bill to close; key the persisted store by shop id and clear on sign-out; add a "Clear all bills" action for rehearsal resets. Also refuse to load an order that is already on an open bill (today the same code can be picked up twice; the second close fails with "order is completed").

### 3.4 Unmatched or mangled items: "Achhota Surf", "urpalage", Devanagari

`lang/normalise.ts:72-92`, `lang/match.ts:40-47, 186-218`, `voice/validate.ts:82-100`.

| Transcript | Result | Why |
|---|---|---|
| `Achhota Surf` | three Surf packs tie at 0.44 | "achhota" is not in `SIZE_WORDS`, so the size hint is lost and the phrase "achhota surf" misses every alias |
| `urpalage` | no candidates | one token; no alias is close; fuse threshold needs similarity ≥ 0.62 after length ratio |
| `Oru Parleji` | no candidates | "parleji" vs vocabulary "parle": length ratio 5/7 kills it |
| `orupaarleji` | no candidates | number word fused to the product |
| `दो किलो चीनी` | no candidates, qty 1 | tokenizer keeps U+0900-0DFF (`normalise.ts:81`) but number words, units, aliases and `phoneticKey` (`match.ts:43`, `[^a-z0-9]`) are Latin only |
| `பில் ஒன்று, ரெண்டு கிலோ சக்கரை` | no command, no candidates | same |

When a segment has no candidates the LLM cannot rescue it: rule 1 of the prompt and `validate.ts` allow only ids that were offered. Its only move is `ask_clarification` with zero options. The text "enna porul? Sariyaana item sollunga" is not in the repo; it is the LLM's own free-text `question`, passed through at `validate.ts:200` and shown at `counter.tsx:292`. So the card has a question and no chips, and the owner has nothing to tap.

On the Devanagari report specifically: the repo sends `mode=translit` (`stt.ts:39`), which Sarvam's docs describe as Roman script only (https://docs.sarvam.ai/api-reference-docs/speech-to-text/transcribe). Two explanations fit, and I could not tell which from here:
- the deployed function is not this code, or Sarvam does not always honour translit with `language_code=unknown`. Check the grey mic bubble: that is the raw transcript.
- what you saw was the green echo box. `echo-text.ts:44-77` deliberately writes Hindi and Tamil echoes in native script ("बिल 2, 3 आइटम"), and `src/owner/echo.ts:49` falls back to that server text when the bill did not change.

Either way the fix is the same: make the language core script-agnostic. Details in section 4.

### 3.5 Receipt and picked-up bills show "1 g" / "1 l" for pack goods

`0006_bill_fns.sql:102` and `0007_order_fns.sql:107` snapshot `products.unit`. For Surf Excel 500 g that is `g`, so the receipt (the screen with the QR, the most photographed screen of the demo) reads "1 g · ₹63 / g". The open bill is right ("1 pcs") because `src/lib/lineQty.ts` handles it client-side. This is listed as open in `docs/spikes.md` and was not fixed.

Fix (S, 1 h): one migration: `case when p.is_loose then p.unit else 'pcs' end` in `close_bill` and `place_order`. Also show "pc"/"pkt" rather than "pcs" in `LineItemRow`.

### 3.6 Seed prices: sugar ₹48 is by design, but 39% of rows are above MRP

`supabase/seed/stock.ts:47-58`: shop rate = MRP ± 5%, hashed per shop. Loose sugar has "MRP" 46, so Mylapore is ₹44, T. Nagar ₹48, Velachery ₹45. Not a bug, and ₹44-48/kg is realistic.

The real problem: 175 of 446 shop rows are priced above the product's MRP (Madhur Sugar 1 kg MRP 58 sells at ₹60 in Mylapore; Surf 500 g MRP 62 at ₹63), and some land on odd paise (₹55.11). Selling packaged goods above MRP is not something a kirana does, and a judge who knows retail will notice.

Fix (S, 30 min): pack goods at MRP × 0.92-1.00 rounded to whole rupees; loose goods ± 5% whole rupees. Reseed with `--reset-demo`.

### 3.7 "sarkkarai" on screen

`counter.tsx:112` shows `resp.transcript` verbatim, so the bubble shows Sarvam's romanisation. It still matched (phonetic alias, 0.92). It is not a typo in your code, but it reads like one on a projector.

Fix (S, 1 h): show a cleaned line instead of the raw transcript: rebuild it from the resolved intents ("Bill 1 · 2 kg Sugar · 1 Fortune Oil 1 L") and keep the raw text small and grey underneath, or hide it behind a debug flag.

### 3.8 Voice round trip can hang for up to ~40 s

`stt.ts:54` (10 s), `llm.ts:110` (8 s per attempt, 2 attempts per model, N models). The client has no timeout and the talk button ignores presses while busy (`TalkButton.tsx:122`). On conference Wi-Fi one slow call freezes the counter with "Thinking…".

Fix (S, 1 h): STT 6 s; LLM 4 s primary, one attempt, then fallback 4 s; client-side 10 s abort with a "Didn't get that, say again" toast; `tool_choice: 'required'` (`llm.ts:52`) if Haiku accepts it.

### 3.9 No deployed HTTPS URL; phone demo will not work as is

`voice/cors.ts:2` allows only `http://localhost` and `127.0.0.1` unless the `ALLOWED_ORIGINS` secret is set, and browsers give the mic only to HTTPS or localhost. A laptop on `localhost:3000` works. A phone on the LAN IP gets no mic and no voice function.

Fix (S, 1.5 h): deploy the static export (Vercel/Netlify/Cloudflare Pages), set `ALLOWED_ORIGINS`, test on the actual phone.

### 3.10 Close and pay need three taps

Voice "Bill 1 close" opens a review sheet; "Close bill" is a tap, then the payment mode is a tap, then "Done". The talk button is covered by the modal. Not a bug, but it is the most visible gap against "truly voice-first". See feature F3.

### 3.11 Smaller issues

| Issue | Where | Fix |
|---|---|---|
| Echo is English text spoken with a Tamil/Hindi voice | `src/owner/echo.ts`, `counter.tsx:97` | Use the server's localised echo, or localise the client one. |
| TTS keeps talking when the owner presses to speak again | `TalkButton.tsx:121` | Call `tts.cancel()` on press. |
| Clarification reads back the garbled phrase, not the question | `src/owner/echo.ts:48` | Speak `question`; never speak `spoken_phrase`. |
| Keyterms: first 50 of 66 brands by row order, none on a cold isolate | `pipeline.ts:167` | Section 4.5. |
| Catalogue cache 60 s per isolate: a new alias or price takes up to a minute to apply | `catalogue-cache.ts:7` | Bust on `upsert_alias` (send a `refresh` flag) or drop TTL to 15 s. |
| Out-of-stock items only lose 5% score at the counter; nothing tells the owner stock is 0 | `match.ts:337` | Show a "0 left" tag on the line. |
| `dev/close-sheet` route ships in the bundle and is not behind the dev guard | `app/dev/close-sheet.tsx`, `app/_layout.tsx:52-55` | Exclude `app/dev` from production or guard it. |
| `place_order` creates a temp table per call | `0007_order_fns.sql:38` | Rewrite with CTEs (post-finale). |
| Customer loses the order page on navigation; no order list | `app/customer/` | Add "My orders" (S). |

---

## 4. Voice robustness plan

Principle: put a deterministic clean-up step between Sarvam and the segmenter, widen what the matcher tolerates, and give the LLM a real rescue path. All of it is unit-testable with text.

### 4.1 New `lang/prenormalise.ts`, called first in `pipeline.ts` (before `segmentUtterance`)

Keep the raw transcript for display and telemetry; segment the normalised one.

```ts
// 1. Bill homophones: only directly after "bill" (+ optional "number")
const BILL_NUM = { to:'2', too:'2', tu:'2', tow:'2', won:'1', van:'1', for:'4', fore:'4', free:'3', tree:'3' };
s = s.replace(/\b(bill|bil)\s+(?:(?:number|no)\s+)?(to|too|tu|tow|won|van|for|fore|free|tree)\b/gi,
              (_m, b, w) => `${b} ${BILL_NUM[w.toLowerCase()]}`);

// 2. Order codes: "4 8 2 1", "48 21", "four eight two one" -> "4821"
//    (map digit words to digits when they sit in a run, then join runs that total 4 digits)
s = s.replace(/\b\d{1,3}(?:[\s,-]+\d{1,3}){1,3}\b/g, (m) => {
  const d = m.replace(/\D/g, ''); return d.length === 4 ? d : m; });
```

Run through the prototype, these turn every failing row of 3.1 and the first three failing rows of 3.2 into the right command. Guard rule 2 so it fires only within two tokens of `order|ready|pickup|code` to avoid joining real quantities ("2, 3 Maggi").

Also add here:
- `"bill" + number` variants in Tamil/Hindi words: `bill rendu`, `bill do` already work; add `bil`, `pil`, `beel`.
- Split a fused leading number word: `^(oru|ek|rendu|do|moonu|teen)(?=[a-z]{4,})` → insert a space, only when the remainder then matches something better than the whole (try both, keep the higher score).
- Strip one leading stray vowel before a known size word or alias: "achhota" → "chhota", "esurf" → "surf" (try-both rule again).

### 4.2 Native script

Hindi: a table-driven Devanagari → Latin transliterator is about 30 lines (consonants, vowels, matras, virama, drop the word-final schwa). Prototype results:

| Input | Romanised | Match |
|---|---|---|
| `दो किलो चीनी` | `do kilo cheenee` | 2 kg Sugar 0.92 |
| `बिल 2, छोटा सर्फ` | `bil 2, chhota sarph` | Bill 2 + smallest Surf 0.85 |
| `बिल दो, एक किलो चीनी और तीन मैगी` | `bil do, ek kilo cheenee aur teen maigee` | Bill 2, 1 kg Sugar 0.92, 3 Maggi 0.66 |

Tamil: plain transliteration is not enough, because Tamil script does not mark voicing. `பில்` comes out as "pil", `ரெண்டு` as "rentu", `பார்லே ஜி` as "paarle ji". Do both of these:
- a small native-script keyword table mapped straight to canonical tokens before transliteration: `பில்→bill`, numbers `ஒன்று/ஒரு→1 … பத்து→10`, `அரை→0.5`, `கிலோ→kg`, `லிட்டர்→l`, `பாக்கெட்→pcs`, `ரெடி/தயார்→ready`, `ஆர்டர்→order`, `மூடு/க்ளோஸ்→close`; same for Hindi `बिल, तैयार, बंद, ऑर्डर`;
- extend `phoneticWord` in `match.ts:49-73` with voicing folds used on both sides of the comparison: `b→p`, `d→t`, `g→k`, `j→s` after transliterated Tamil only, plus `nt→nd`. Simpler alternative: add Tamil-script aliases for the 40 hero products to `supabase/seed/aliases.ts` and let exact match do the work.

Also widen `phoneticKey`'s split (`match.ts:43`) so it does not silently drop non-Latin text.

### 4.3 Matcher thresholds and aliases

- `match.ts:196-201`: fuzzy needs `t.length >= 4` and `sim >= 0.62` after multiplying by length ratio. Add a prefix bonus: if the vocabulary word is a prefix of the token or the reverse and at least 4 characters overlap, floor the similarity at 0.7. That fixes "parleji" → "parle".
- Add a whole-chunk compact fuzzy pass: compare `compactKey(chunk)` against all compact alias keys with Fuse (threshold 0.35) when the word-level pass finds nothing. That is the path for "surfexcel"-type joins that are also misspelt.
- Add ASR spellings seen in recordings as aliases: `parleji`, `parle ji`, `parlegi`, `sarkkarai`, `achhota surf`. Every recording session should end with reading `voice_events` and adding what was heard.
- Add `achhota`, `chotta`, `chhotu`, `sinnadhu`, `chinnadhu`, `periyadhu`, `badaa` to `SIZE_WORDS` (`normalise.ts:34-39`).
- Add `to`, `too`, `for`, `la`, `ku`, `ka`, `ki`, `ko` to the filler list only at chunk edges, so a stray "to" never becomes a product phrase.
- Quantity cap: a bare number ≥ 1000 with no unit is never a quantity.

### 4.4 LLM rescue path

Today a segment with no candidates is dead. Change:
- When any item segment has no candidate or a top score below 0.5, include a compact catalogue digest in the user prompt (one line per product: `id | name`, about 150 lines, roughly 2k tokens) and tell the model it may pick from the digest for those segments only. Add those ids to the `Pool` in `validate.ts:51-67` for that request.
- Cap confidence for digest picks at 0.7 in `validate.ts` so they always arrive as "?" lines with chips. The sale never stops and the owner confirms with one tap.
- Add to `COMMON_RULES` in `prompt.ts`: "The transcript comes from speech recognition and may have words joined, split or misspelt (`urpalage` = `oru Parle-G`, `Bill to` = `Bill 2`). Decode by sound."
- Never let the LLM write the clarification text. Replace `validate.ts:200` with fixed, localised strings from `echo-text.ts`, and require at least 2 options (fall back to the top fuzzy matches or the 5 most-sold items).
- Add `mark_order_ready` and the new `pickup_order` examples to `OWNER_RULES`, including a spaced-digit example.

### 4.5 Sarvam options

- Keyterms (`pipeline.ts:167`, `stt.ts:41-43`): send a fixed command list first (`Bill`, `close`, `cancel`, `ready`, `pickup`, `order`), then hero product names (`Parle-G`, `Surf Excel`, `Fortune`, `Maggi`), then brands by sales count. The API takes up to 50 terms of up to 64 characters on `saaras:v4`. Stop skipping keyterms on a cold isolate: the fixed list needs no catalogue.
- Warm the function when the counter mounts (one cheap request) so the first utterance on stage is not the cold one (~2.3 s extra per `docs/spikes.md`).
- Pass `language_code` from a per-shop setting when the shop is single-language, and store Sarvam's `language_probability`. If the transcript still contains Indic script after a translit request, run 4.2 and log it.
- Log the raw Sarvam JSON and the mode used into `voice_events` so "what did it actually hear" is answerable after every rehearsal.
- Do not switch STT provider this week.

### 4.6 Deterministic fast path (also the biggest latency win)

`pipeline.ts:214` calls the LLM whenever there is any item. Skip it when every item segment has a locked candidate ≥ 0.9 and no context-dependent words (`hatao`, `remove`, `aakku`, `karo`, `last`) are present; build `add_items` straight from the matcher with `resolveLineQuantity`. "Bill 1, rendu kilo sakkarai, Fortune oil one litre" then returns in STT time plus about 100 ms instead of 2-3 s.

### 4.7 Test set to add

Extend `supabase/functions/_shared/lang/__tests__/lang.test.ts` with a table-driven "ASR torture" suite. Every row below was run against the current code; the expected column is what it should do after the fixes.

| Input | Today | Expected |
|---|---|---|
| `Bill to chhota Surf` | no switch | switch 2 + Surf 500 g |
| `Bill too, chhota surf` | no switch, Toor Dal candidate | switch 2 + Surf 500 g |
| `Bill for, oru Parle-G` | no switch, Fortune candidate | switch 4 + Parle-G |
| `Bill to close` | closes active bill | close Bill 2 |
| `Bill won, rendu kilo sakkarai` | no switch | switch 1 + 2 kg sugar |
| `Achhota Surf` | 3-way tie 0.44 | Surf 500 g ≥ 0.85 |
| `urpalage` | none | Parle-G via rescue, "?" line |
| `Oru Parleji` / `orupaarleji` | none | 1 Parle-G |
| `दो किलो चीनी` | none | 2 kg sugar |
| `बिल 2, छोटा सर्फ` | none | switch 2 + Surf 500 g |
| `பில் ஒன்று, ரெண்டு கிலோ சக்கரை` | none | switch 1 + 2 kg sugar |
| `order 4 8 2 1 ready` | item qty 4 | order_ready 4821 |
| `Order four eight two one ready` | item qty 4 | order_ready 4821 |
| `order 48 21 ready` | item qty 48 | order_ready 4821 |
| `order 4821 is ready` | item qty 4821 | order_ready 4821 |
| `4821 pickup` / `pickup 4821` | item qty 4821 | order_pickup 4821 |
| `4821` | item qty 4821 | clarification, never an item |
| `rendu kilo sarkkarai` | sugar 0.92 | unchanged (regression guard) |
| `Bill 1, 2 kilo sugar, 3 Maggi` | correct | unchanged: digit joiner must not fire |

Plus:
- `validate.test.ts`: quantity cap; digest ids accepted only for weak segments and capped at 0.7; fixed clarification strings.
- A pipeline test with mocked fetch asserting the fast path makes zero LLM calls for a clean utterance.
- One Playwright spec that drives the typed path through bill → close → pay and order → ready → pickup. The WAV fixtures already sit in `e2e/fixtures/audio/`; nothing uses them.
- A `scripts/replay-voice-events.ts` that pulls the last N transcripts from `voice_events` and prints segment + candidates, so every rehearsal feeds the test table.

---

## 5. Proposed features for the finale

Effort: S ≤ 3 h, M 4-8 h, L > 8 h (one person). Criteria: **Reach** (problem size and plan to reach users), **Voice** (truly voice-first), **Build** (working build and own code), **Consistency** (deck, code, video, app agree).

| # | Feature | Moves | Effort | Depends on | Risk | Files |
|---|---|---|---|---|---|---|
| F1 | **Voice robustness pack** (section 4.1-4.5, 4.7) | Voice, Build | M, 8-10 h | none | Low. Pure code with tests. | `lang/prenormalise.ts` (new), `segment.ts`, `normalise.ts`, `match.ts`, `prompt.ts`, `validate.ts`, `pipeline.ts`, `stt.ts`, `seed/aliases.ts`, tests |
| F2 | **Demo-blocker fixes** (3.3, 3.5, 3.6, 3.7, 3.8, 3.11 top rows) | Build, Consistency | S-M, 5 h | reseed | Low | `billStore.ts`, `applyIntents.ts`, `orders.tsx`, `counter.tsx`, new migration 0009, `seed/stock.ts`, `stt.ts`, `llm.ts`, `echo.ts` |
| F3 | **Hands-free order loop**: "4821 ready", "4821 pickup", "Bill 1 close" → auto-confirm with spoken total → "cash" / "UPI vandhachu" marks paid. Talk dock on every owner tab. (Deck item: voice mark-ready and pickup.) | Voice, Consistency | M, 6-8 h | F1 | Medium. Auto-confirm needs an undo window. | `intents.ts`, `tools.ts`, `segment.ts`, `validate.ts`, `applyIntents.ts`, `counter.tsx`, `orders.tsx`, `owner/_layout.tsx`, `CloseBillSheet.tsx` |
| F4 | **Fast path** (4.6) | Voice, Build | S-M, 3-4 h | F1 | Low-medium. Keep the LLM for anything not locked. | `lang/fastpath.ts` (new), `pipeline.ts`, tests |
| F5 | **Stock you can see and speak**: owner Stock tab with counts and a low-stock list; "Surf evlo irukku?" answers with the number; "maal aaya, pathu Surf" receives stock via a new `adjust_stock` RPC. | Voice, Build, fixes observed gap 3 | M, 6-8 h | migration | Low | `app/owner/stock.tsx` (new), `owner/_layout.tsx`, migration 0010, `rpc.ts`, `db.ts`, `intents.ts`, `tools.ts`, `prompt.ts`, `echo-text.ts` |
| F6 | **30-second morning briefing** (deck item): one RPC returns out/low stock, pending orders, yesterday's sales and bill count; client builds a ≤ 60-word script in ta/hi/en, speaks it, shows the text; "aur batao" / "chup". | Voice, Reach, Consistency | M, 6 h | F5's queries | Low. Browser TTS voice quality for Tamil depends on the device: test on the demo device. | migration 0011 (`get_briefing`), `app/owner/briefing.tsx` (new) or a card on the counter, `echo-text.ts` |
| F7 | **Festival demand warning** (deck item) inside the briefing: compare last year's Pongal window (Pongal is 14-15 Jan 2027, a month after the finale) with a normal fortnight per product; flag ≥ 2× uplift where stock is below the uplifted need. Needs seeded history. | Reach, Consistency | M, 5-6 h | F6, seed | Medium. The data is synthetic; say so on the slide. | `seed/history.ts` (new: last-year daily sales per product), `scripts/seed.ts`, migration (`sales_history` table or backdated bills), `get_briefing`, add jaggery/ghee/moong/cashew/raw rice to `seed/products.ts` if missing |
| F8 | **Voice reorder to a supplier** (deck item): "Ravi Agencies ku order: pathu Surf, anju Fortune" → read-back → opens a prefilled WhatsApp message (`wa.me`). Briefing items get an "order pannu" action. | Voice, Reach, Consistency | M, 6 h | F5, F6 | Medium. New table + intent; keep it to one screen. No supplier login. | migration (`suppliers`, `purchase_orders`), `intents.ts`, `tools.ts`, `segment.ts`, `app/owner/suppliers.tsx` (new) |
| F9 | **Hosted HTTPS + installable PWA** (stands in for "Android APK"): deploy, manifest, icons, "Add to Home screen", `ALLOWED_ORIGINS`. | Build, Reach | S, 3 h | none | Low | `app.json`, `public/manifest.json`, README, Edge Function secret |
| F10 | **Android APK** (deck item) | Consistency | L, 10-14 h | F9 | High. Native recorder and TTS are stubs that throw; needs `expo-audio`, `expo-speech`, AsyncStorage for auth, a dev build and device testing. A WebView/TWA wrapper is cheaper (M) but mic permission in a WebView is its own risk. | `recorder.native.ts`, `tts.native.ts`, `supabase.ts`, `app.json`, EAS config |
| F11 | **Offline billing with sync** (deck item) | Reach | L, 10+ h | F4 | High. The lang core is pure TypeScript and already bundles into the client, so an offline typed/tap path with a queued `close_bill` (it is idempotent on `client_bill_id`) is feasible, but STT cannot run offline, so voice still dies. | `billStore.ts`, service worker, `counter.tsx` |
| F12 | **Bluetooth receipt printing** (deck item) | Consistency | M-L, 6-10 h | printer in hand | High. Web Bluetooth + ESC/POS, Chrome on Android only, hardware-dependent on stage. | new `src/owner/print.ts` |

### Recommended scope: 5 days, 2 people

In order: **F2 → F1 → F9 → F4 → F3 → F5 → F6 → F7**, with **F8 as the only stretch**. Skip F10, F11, F12 and say so in the deck as "next", honestly.

Why this cut:
- F1-F4 make what you already show work every time and make it visibly faster. Judges score the working build and whether it is truly voice-first; a bill switch that fails once on stage costs more than any new feature earns.
- F3 closes the loop the demo already tells (customer orders → owner hears it → ready → pickup → paid) with zero taps on the owner side. That is the strongest single "voice-first" moment available.
- F5-F7 deliver three deck promises (stock, briefing, festival) on one shared set of queries, and give the pitch its reach story: "Pongal is in 32 days; last year you sold three times the jaggery; you have 4 kg".
- F10-F12 are each a day or more, hardware- or platform-dependent, and add nothing a judge can hear. A PWA on the phone's home screen covers "it runs on the shopkeeper's Android phone".

Budget: about 45 hours of build inside roughly 60 available (2 people × 4 build days × 7-8 h), leaving a third for device testing and the things that go wrong.

### Day-by-day

Person A = voice/language core and Edge Function. Person B = client, SQL, seed, deploy.

**Day 1, Tue 8 Dec: stop the bleeding**
- A: `prenormalise.ts` (bill homophones, digit joiner), quantity cap, size-word and filler additions, the test table from 4.7 (first 9 + order rows). Deploy `voice`.
- B: F2 in full: pickup/empty-bill fix, store keyed by shop + clear on sign-out, migration 0009 for line units, seed price rule, timeouts, cleaned transcript line. Reseed. F9: deploy static site over HTTPS, set `ALLOWED_ORIGINS`, open it on the demo phone.
- End of day: record the Round 2 demo script again on the hosted URL; every utterance that fails goes into the test table.

**Day 2, Wed 9 Dec: robust and fast**
- A: Devanagari transliteration + Tamil keyword table + native aliases for hero items; LLM rescue digest; fixed clarification strings; keyterms and warm-up; then F4 fast path with tests.
- B: F3: `pickup_order` intent end to end, ready/pickup phrase variants, talk dock on all owner tabs, voice confirm-close and voice payment with a 5-second undo toast.
- End of day: full owner loop with hands off the screen, three times in a row.

**Day 3, Thu 10 Dec: stock and briefing**
- A: stock query intent ("evlo irukku / kitna bacha"), `adjust_stock` voice intent ("maal aaya"), echo strings in ta/hi/en; briefing script builder and TTS pacing.
- B: `adjust_stock` + `get_briefing` RPCs with integration tests; Stock tab (count, low-stock first, tap to adjust); briefing card with Play/Stop and text.
- End of day: "what's low, what sold yesterday, what's waiting" spoken in Tamil in under 30 s.

**Day 4, Fri 11 Dec: festival, polish, freeze**
- A: festival comparison in `get_briefing`, replay script over `voice_events`, final alias additions from all recordings, latency numbers for the deck (fast path vs LLM path).
- B: seed last year's sales history + Pongal products; README (hosted URL, architecture, how the voice pipeline works, test instructions), remove dead npm scripts, one Playwright smoke spec; PWA manifest.
- Stretch only if everything above is green by 3 pm: F8 supplier reorder via WhatsApp.
- **Feature freeze at end of day.** Tag the commit, redeploy, run `--reset-demo`.

**Day 5, Sat 12 Dec: rehearse, do not build**
- Run the full demo five times on the real devices, on a phone hotspot, with background noise playing. Fix only what breaks. Record the backup video from the frozen build. Update the deck so every claim maps to something in the build (section 6.8). Print the demo cue card.

**Sun 13 Dec:** finale. Reset data on arrival, warm the function, check mic permission, run once.

---

## 6. Other improvements

### 6.1 UX for a noisy counter
- Let the owner speak again while the previous utterance is processing: queue recordings instead of ignoring the press (`TalkButton.tsx:122`).
- Cancel TTS on press; shorter echo ("Bill 1, ₹412").
- Confirmation by sound: a short distinct beep for "added", a different one for "didn't catch"; the owner is looking at the customer, not the screen.
- "?" lines: allow fixing by voice ("illa, periya Surf" / "nahi, bada wala") rather than chips only.
- Earphone/hardware button as push-to-talk (PRD OB-1): `mediaSession` play/pause handlers get a wired-earphone button in Chrome for an hour of work. Good stage prop.
- Recommend and demo with a clip-on or earphone mic. The PRD says this already; do it on stage.
- Show the active bill number much larger; announce the bill number first in every echo.

### 6.2 Performance and latency
- Fast path (F4) and function warm-up are the two big wins.
- Send the top 5 candidates only (already done) and trim the system prompt; the Anthropic cache marker is already set (`llm.ts:42`).
- Compress audio: 16 kHz WAV base64 is about 43 kB per second of speech. Opus/WebM via `MediaRecorder` would cut upload by 8-10× on bad Wi-Fi; Sarvam accepts multiple codecs. Only do this if rehearsal shows upload is the bottleneck.
- Client and function both load the full catalogue; fine at 150 rows.
- `scripts/latency.ts` is referenced but missing: write it or remove the npm script, and put real p50/p90 numbers in the deck.

### 6.3 Code quality
- Two echo builders (`_shared/voice/echo-text.ts` and `src/owner/echo.ts`) disagree on language. Keep one.
- `VoiceResponse.stub` and the `spike: 'health'` branch are Wave 0 leftovers.
- `callRpc` casts around missing generated types (`db.ts:124-132`): regenerate `database.types.ts` with functions.
- `AGENTS.md` says routes live in `src/app/`; they live in `app/`. Fix it, since agents read it.
- No `supabase/config.toml`; migration history on the hosted project does not match the repo. Reconcile before anyone else tries to stand it up.
- `e2e/` has fixtures and no specs; `llm-bench.ts` is stale.

### 6.4 Security
- **Stock counts leak to customers.** `0003_rls.sql:25-26` lets every signed-in user, including anonymous customers, `select *` on `shop_products`, and Realtime publishes the full row. The PRD (CM-3) says customers must never see the count. Fix after the finale with a view or column grants (`grant select (id, shop_id, product_id, price_paise) …` plus a `stock_band` generated column). Mention it as known if asked.
- `shops.upi_vpa` is readable by everyone. Acceptable (it is printed on the QR), but note it.
- Demo owner password ships in the bundle. Fine for judging; rotate it after the event, and run `--reset-demo` right before the demo because anyone with the link can alter stock.
- The `health` branch answers before the auth check (`voice/index.ts:46-56`) and reveals which secrets are set. Remove it.
- No rate limit on `voice`: any anonymous session can spend Sarvam and OpenRouter credits. Add a per-user per-minute cap (count recent `voice_events`) and set a spend limit on both provider dashboards before publishing the URL.
- `voice_events` stores transcripts with user ids and no retention rule. Fine for now; say "transcripts, not audio, are stored" in the deck.
- Good and worth saying on stage: keys never reach the client, every write is an owner-checked RPC, prices are re-computed server-side, the LLM cannot invent a product id.

### 6.5 Observability
- Add `raw_transcript`, `normalised_transcript`, `stt_language_probability`, validation `notes` and LLM `attempts` to `voice_events`; write `correction` when a chip is tapped (the column exists and is never written).
- A hidden `/owner/voice-log` page listing the last 50 utterances with timings. It is also a strong "we measure accuracy" slide.
- One accuracy number for the deck: share of utterances applied without a tap, from `voice_events`.

### 6.6 Docs / README
- Add: hosted URL, 60-second "try this" script with exact phrases, architecture diagram of the voice pipeline, what is real vs seeded, how to run tests, known limits.
- `docs/spikes.md` is a good engineering log; link it from the README as evidence of process.

### 6.7 Docker
- Works. Add a `HEALTHCHECK`, pin `nginx:alpine` and `node:22-slim` by digest or minor version, and note in the README that `localhost:3000` is required for the mic unless served over HTTPS.

### 6.8 Deck / video / app consistency
Things the current materials say, or imply, that the build does not do. Fix the words or build the thing:

| Claim | Reality | Action |
|---|---|---|
| "Nearby shops" | Fixed list of 3 seeded shops | Say "choose your shop"; or add area filter |
| Voice mark-ready / pickup (NEXT) | Ready is fragile, pickup is typed | F3 |
| Morning briefing, festival warnings (NEXT) | Absent | F6, F7; label history as simulated |
| Supplier reorder / supplier mode (NEXT) | Absent | F8 as WhatsApp hand-off, or keep as NEXT |
| Android APK (NEXT) | Web only | Say "installable web app today, native next" |
| Offline billing with sync (NEXT) | Bills survive refresh only | Keep as NEXT; do not demo |
| Bluetooth printing (NEXT) | Absent | Keep as NEXT; show share-to-WhatsApp receipt |
| "Stock movements" | Sales only | F5 adds receipts/adjustments |
| Tamil + Hindi + English | Romanised only; echo voice mismatched | F1 |

Re-record the video from the frozen Day 4 build so video and app are the same commit, and put the commit hash on the last slide.

---

## 7. Live-demo checklist for 13 Dec

### Before leaving for the venue
- [ ] Frozen build deployed over HTTPS; `ALLOWED_ORIGINS` includes it; same build in Docker on the laptop (`localhost:3000`) as a second path.
- [ ] `npm run seed -- --reset-demo` run; verify sugar, Surf, Parle-G, Fortune, Maggi prices and stock in the demo shop by eye.
- [ ] Sarvam and OpenRouter balances topped up and spend caps set; `LLM_FALLBACK_MODELS` set to a second model.
- [ ] Backup video on the laptop and on a phone, playable offline.
- [ ] Phone hotspot with data as the primary network; venue Wi-Fi is the backup, not the other way round.
- [ ] Wired earphone mic or clip mic, plus a spare. USB-C adapter if needed.
- [ ] Demo cue card printed: exact phrases, in order.

### On arrival
- [ ] Open the app on both devices (owner device, customer phone). Sign in. Allow mic and notifications on both.
- [ ] Clear old bills (new "Clear all bills", or clear site data) so Bill 1-5 are free.
- [ ] Check device volume and that a Tamil TTS voice exists on the owner device (`speechSynthesis.getVoices()`); if not, force English echo.
- [ ] One throwaway utterance on each device to warm the Edge Function and the mic. Repeat 2 minutes before going on.
- [ ] Close every other tab; do-not-disturb on; screen sleep off; brightness up.

### Seed state the script relies on
- Mylapore (shop 1): sugar ₹44/kg in stock, Fortune 1 L in stock, Surf 500 g in stock, Parle-G in stock; Maggi 70 g and Aavin Curd out of stock.
- T. Nagar (shop 2): Fortune Sunflower 1 L out of stock with Sundrop / Gold Winner / Saffola in stock (substitute demo).
- If F7 ships: last-year Pongal history and low jaggery stock in the demo shop.
- No active customer orders before the demo starts (so the one you place is the only code on screen).

### Fallback ladder (decide now, not on stage)
1. **A phrase is misheard:** say it once more, slower. If it fails twice, tap the chip or use the search box and keep talking. Never retry a third time.
2. **STT is down or slow (> 6 s):** type the same phrase into "Or type here…". It runs the same pipeline without Sarvam. Say out loud that this is the built-in fallback.
3. **LLM is down:** with F4, clean phrases still work through the fast path. Stick to the cue-card phrases.
4. **Wi-Fi drops:** switch to the hotspot; open bills survive the reload.
5. **Hosted site unreachable:** laptop Docker build on `localhost:3000`, same backend.
6. **Backend unreachable:** play the backup video and narrate; show the code and tests live instead.
7. **Realtime does not push the order:** switch tabs on the owner device (the hooks refetch on focus).

### Rehearse until boring
- [ ] The full loop, hands off the owner screen: "Bill 1, rendu kilo sakkarai, Fortune oil one litre" → "Bill 2, chhota Surf, oru Parle-G" → "Bill 1 close" → "cash".
- [ ] Customer phone: "Fortune oil irukka?" → substitute → add → place order → read the code aloud digit by digit.
- [ ] Owner: "order <code> ready" spoken as four separate digits → customer phone announces → "<code> pickup" → close → paid.
- [ ] One Hindi utterance and one Tamil utterance by a second speaker, to show it is not tuned to one voice.
- [ ] A deliberate mistake and recovery ("Surf hatao" or tapping a "?" chip), because judges trust a demo that shows the failure path.
- [ ] Briefing: one tap or one phrase, under 30 seconds, ends on the festival line.
- [ ] Timing: whole demo inside the slot with 30 seconds spare; who speaks, who holds which device.
- [ ] Run it once with crowd noise playing from a speaker at counter distance.

### Do not do on stage
- Do not demo anything first built on Day 4 unless it passed five rehearsals.
- Do not switch demo shops mid-demo.
- Do not show the Orders tab with stale orders, or the receipt for a pack item before the unit fix (3.5) is deployed.
