# Round 4 review: `round3-finale` (Annachikadai)

Reviewer: independent; I did not write this code. Scope: `git diff 71b14b1..HEAD` on `round3-finale`, worktree `/home/claude/repo/wt-finale`.

I reviewed the work up to `a1bd590`. The fixes are 8 commits on top of it, `b5e6a44` to `2c0e45d`, and this file is committed after them. Nothing was pushed, deployed, migrated or seeded.

## Verdict

**Go for the phone test, with fixes.** The round-4 work is careful. The safety rules from the brief are really there and unit-tested:
- utterances are dropped during the close countdown;
- hands-free switches off after 3 failures and when the tab is hidden;
- the mic is muted while the app speaks;
- add_product always needs a confirm;
- the chip `then` default no longer falls through to add_items.

The migrations apply cleanly twice and behave as documented.

I found and fixed 11 real defects. Four of them could corrupt data or leave the owner stuck on stage:
- a duplicate item from a double Confirm;
- a silent catalogue price change from "rendu 20 rupees" after billing;
- a mic stream leak from a double tap;
- Undo leaving the wrong expiry date behind.

What remains is mostly about the real phone and the real venue. Hands-free in a noisy hall is the biggest stage risk, and hold-to-talk is the fallback.

## Defects fixed

Each fix has a regression test that fails without the fix. I checked this by stashing each fix and re-running its tests.

| # | Where (after fix) | Defect | Test |
|---|---|---|---|
| 1 | `src/voice/listeningCore.ts:171`, `:240` | **Mic stream leak / duplicated frames.** Each of these called `FrameSource.start` twice: a double tap on "Asleep — tap to wake", the wake word firing twice, or stop + start while the permission prompt was open. The web source holds one `stream`, so the first stream was overwritten. It was never released, so the mic indicator stayed on, and both streams fed the VAD. Mic starts are now serialised, and a second wake while one is opening is ignored. | `src/voice/__tests__/listeningCore.test.ts` "mic starts never overlap" (2 tests) |
| 2 | `supabase/migrations/…0017_create_product.sql:113` | **Duplicate item on double submit.** A double-tapped Confirm, a tap racing a spoken "seri", or a retry after a client timeout: two concurrent `create_product` calls did not see each other's uncommitted `products` row. **Reproduced on PG16:** both returned `created:true`, and the shop got two rows of the same item, each with the opening stock. Fix: a per-shop `pg_advisory_xact_lock`. Re-run: one row, and the second call returns `created:false`. | SQL, two parallel psql sessions (`/tmp/cp.sql`) |
| 3 | `src/owner/ownerVoice.ts:440` | Same defect on the client. `confirmProduct` had no in-flight guard, and its `finally` set `busy:false` even when it ran inside a voice round trip. That re-opened the dock while that request was still in flight. Fix: a `confirming` flag, and `busy` is left alone if it was already set. | `ownerVoiceR4.test.ts` "double-tapped Confirm…", "…leaves that request busy" |
| 4 | `supabase/migrations/…0016_expiry.sql:148,177`; `src/owner/voiceActions.ts:351,372`; `src/lib/rpcTypes.ts` | **Undo of a dated receipt left the receipt's expiry on the shelf.** **Reproduced:** jaggery had stock and no date; receiving 10 with "expiry naalaikku" then Undo left it still expiring tomorrow. `adjust_stock` (4-arg) now also returns `previous_expires_on`. The voice Undo calls `set_expiry(previous)` after taking the stock back off. Errors there are ignored, because an emptied shelf is cleared by the trigger anyway. | `voiceActions.test.ts` "Undo of a dated receipt" (2 tests); SQL re-run |
| 5 | `supabase/functions/_shared/voice/validate.ts:676`; `src/owner/voiceActions.ts:408` | **"onnu 50 rs" / "rendu 20 rupees" right after billing an item silently changed that item's catalogue rate.** Probe: last_action = Sugar on a bill, "rendu 20 rupees" gave `set_price sugar ₹20` with no confirm. That is a sale phrase at the counter, and hands-free can hear it from a customer. The server now marks it `needs_confirm`. The client also asks when last_action was a bill line, which covers the old deployed function. After a receipt or a new item, "onnu 50 rs" still writes at once, so rehearsal steps 8 and 10 are unchanged. | `round4-intents.test.ts` "review r4: rendu 20 rupees…"; `voiceActions.test.ts` "price writes that need a confirm" |
| 6 | `src/owner/voiceActions.ts` (same block) | Client-side 3× jump check. The server's add_product "already stocked" path and its last_item path wrote a new rate with no jump check. The client now asks before any set_price that moves the rate more than 3×. | `voiceActions.test.ts` "a rate that moves more than 3x…" |
| 7 | `src/owner/ownerVoice.ts:425` | **"onnu 50 rs" could price the wrong item** after a receipt finished through the "How many came in?" chips. `pickQty` never updated `lastAction`, so the next `last_item` price went to whatever the command before had touched. | `ownerVoiceR4.test.ts` "after a 'how many came?' receipt…" |
| 8 | `src/owner/ownerVoice.ts:312` | **A bare "seri" / "ok" / "haan" with nothing waiting** (a bystander, the TV, a late answer) went to the server. The server read it as a product: "seri" gave "Which one did you mean? Amul Butter / Aavin Ghee" chips, spoken aloud. A yes-word with nothing pending is now ignored. "no" words still go through, so "cancel" keeps its meaning. | `ownerVoiceR4.test.ts` "a bare 'seri' / 'ok'…" |
| 9 | `supabase/functions/_shared/lang/dates.ts:139` | **"expiry 5 din mai" became 31 May 2027.** "mai" / "mei" is how STT often writes Hindi "mein". "agle mahine mei" and "2 hafte mai" had the same problem. These spellings now count as May only next to a day number ("15 mai"). | `round4-intents.test.ts` spoken dates (+5 cases) |
| 10 | `supabase/functions/_shared/voice/vision.ts:180` (`plausibleExpiry`) | **The printed expiry from the vision model went straight into a stock receipt that is written at once.** "2027-02-30" would fail the whole receipt in Postgres. A packing date read as the expiry would mark fresh stock as expired. Only real dates from today to five years ahead are kept now, and a spoken expiry still wins. | `vision.test.ts` "a printed date that is not real, already past…" |
| 11 | `src/owner/stock.ts:50` | The low-stock tag on counter bill lines was always English ("4 left"), even on the Tamil and Hindi counter. It now uses the existing `stock.left` key ("4 மீதி" / "4 बचे"). | `stock.test.ts` "counter tag follows the UI language" |

**Migration edits (0016, 0017):** both files are not yet applied anywhere hosted. The change to 0016 only adds a key to the returned jsonb. The change to 0017 only adds a lock. All 18 migrations still apply twice on a fresh database.

## Defects and risks not fixed (debatable or out of scope)

1. **Customers can read every shop's `expires_on`.** The policy is `shop_products_select … to authenticated using (true)`, and it is pre-existing. Every authenticated user also sees every shop's `upi_vpa`, which is also pre-existing and arguably public anyway. Hiding the column needs column grants, and those would affect owner selects and Realtime. That is too risky two days out. Anon can read nothing: verified "permission denied" on the tables and on every new RPC.
2. **A matched photo is written as a receipt without a confirm tap** (Undo only). The product id comes from the catalogue matcher, never from the model: it must be locked at ≥ 0.85 with the same pack size. Text printed on a pack ("this is Aavin Milk") could still steer the reading towards another stocked item. Prices from the photo only reach the confirm card. I left the receipt flow as designed.
3. **Hands-free cannot hear "stop" during the briefing.** Detection is muted while the app speaks, which is correct for echo. The owner must tap or hold the talk button, which silences everything. Say so in the demo.
4. **Noise and bystanders.** A sentence containing a clear product name ("rendu Parle-G") from anyone near the phone lands on the active bill. Unclear speech gets a spoken "Didn't catch that. Say it again, or pick one." each time. Neither counts towards the 3-error cut-off, which only counts failed round trips. There is no speaker lock.
5. **`stopHandsFree()` acts on the zustand copy of the state**, which React effects sync. A `visibilitychange` within a few milliseconds of a start could be missed. I judged the window negligible and left it.
6. **Worst-case server time is longer than the client timeout:**
   - plain requests: STT 6 s + LLM 2 × 4 s against a 10 s client timeout;
   - photo requests: STT 6 s + vision 2 × 6 s + LLM 2 × 4 s + expiring 2 s, about 28 s, against an 18 s client timeout.

   The function is read-only, so a client timeout loses nothing. The owner hears "Didn't get that".
7. **Writes behind `withTimeout` (15 s)** can commit after the client gave up. A retried receipt would then count twice. This is the round-3 pattern. create_product is now safe against this (fix 2).
8. Undo of a rate fails if the old price was under ₹1, because set_price refuses it. This does not happen with the seed.
9. "5 December" said on 10 December means 5 Dec **2027**: a past day-month is pushed to next year. "do hafte" means 1 week, because "do" is in the ambiguous-number list. Neither is on the rehearsal path.
10. The vision fallback is the first entry of `LLM_FALLBACK_MODELS`, which gets a forced `tool_choice` plus an image. If that model has no vision, the fallback fails, and the result is the name question.
11. Native: hands-free is off and the camera is web only, as documented. Database error texts are English everywhere ("only 7 in stock"). Unit labels "pkt" / "pc" stay English inside Tamil and Hindi lines.
12. Phone and desktop layouts swap at 1024 px. Rotating a large tablet across that width remounts the host, which switches hands-free off.

## Tamil / Hindi wording to check (my judgement; not rewritten)

- `hf.toggle` ta "கை இல்லாமல்" reads as "without a hand" or "armless". Suggestions: "கை தொடாமல்" or simply "ஹேண்ட்ஸ்-ஃப்ரீ".
- `hf.toggleOffA11y` ta "கை இல்லாமல் அணைந்துள்ளது" is awkward.
- `hf.state.asleep` ta "தூக்கம்" is the noun "sleep". "தூங்குகிறது" reads better.
- `voice.undoClose` ta "பில் முடிப்பதை நிறுத்து" is understandable but long for a chip. `voice.undoProduct` is "Undo stock" in all three languages, which is the same label as `voice.undoStock`. That is fine but unspecific.
- Hindi reads naturally throughout. The informal "छोड़ो / भेजूँगा" mixed with the polite "बोलिए" is acceptable.
- Interpolation and plurals: no broken sentences found. `{name}` / `{n}` placeholders match in all three dictionaries (413 keys each), and `t.n` is used only with item and bill counts.

## What I executed and what I only read

**Executed:**
- `npm test`: **735 tests in 42 files pass**. That is 716 before the fixes plus 19 new regression tests.
- `npm run typecheck` and `npm run lint`: clean.
- `voice/index.ts` and `tts/index.ts` under strict `tsc` with the Deno stub (`/tmp/int/denocheck`): 0 errors. Real `deno check` was not run, because there is no binary here.
- PostgreSQL 16 at `/tmp/pg`: all 18 migrations applied twice, using the `review-sql` stubs. Then:
  - the app track's `ex.sql`, with only expected errors;
  - `review-sql` `fixture.sql` + `exercise.sql`, with only expected errors (round-3 behaviour unchanged).
- Extra SQL checks:
  - grants and `search_path=''` on every new or changed function; anon has no execute;
  - the trigger through a real `close_bill`: a partial sale keeps the date, a sell-out clears it;
  - customer and other-owner access;
  - the duplicate-create race and the Undo-expiry case, before and after the fixes.
- `npx expo export -p web` with mock env (`/tmp/rv4/webm`).
- The integration's mocked headless Chrome pass, re-run on the fixed build: **31/31 at 360×740 and 31/31 at 1280×800**, no page errors. Script: `/tmp/rv4/e2e/run.mjs`; it reuses `/tmp/int/e2e/mock.mjs` and the fake mic/camera.
- Pipeline probes for yes-words and price phrases (`/tmp/rv4/zz-probe.test.ts`, kept outside the repo).

**Only read:**
- `TalkButton` hold logic;
- `CameraSheet.web` (stream stop on close looks correct);
- `OwnerScanSheet`, `HandsFreeDock`, `tts.web` / `browserTts` activity reporting;
- the vision prompt and contract checks: the size is checked from the base64 length before anything is decoded; JPEG only, by `/9j/` magic; the image is never stored or logged; the debug log carries only the reading;
- the PostgREST 3- vs 4-arg overload. It should resolve by argument names, but it is unverified on hosted.

**Not run:** hosted Supabase (PG17), Realtime with `expires_on`, real Sarvam / OpenRouter / Picovoice, a real phone.

README rehearsal ("Try it in 60 seconds", 9 steps): every path it references exists, the seed counts it relies on did not change, and the integration hand-off's 18-step rehearsal still works with these fixes.

## Residual risks for the live phone demo, ranked

1. **Hands-free in venue noise.** Bystanders and the PA system can add lines or trigger repeated "Didn't catch that". Plan: demo hands-free in a quiet moment, and keep hold-to-talk as the default.
2. **Echo of the app's own voice** if `ttsStarted` fires late or not at all on Android Chrome. Sarvam `audio.play()` resolves after playback starts. Browser speech relies on `onstart`. A missed start means the echo can be re-sent as a command (for example "2 kg sugar added" adds sugar again).
3. **Deployment order.** If the web app ships before the new voice function, "Surf rate 62" and "enna expire aagudhu" are parsed by the old function as items and land on the bill. Deploy migrations, then the function, then the web app.
4. Camera on the demo phone: HTTPS, the rear camera, and whether the vision model reads Indian packs at all. Latency can approach the 18 s client cap.
5. **The mic held by two streams at once** (the hands-free stream plus the hold-to-talk recorder) on the specific Android device.
6. TTS language for the new Tamil and Hindi lines. The Sarvam voice quality has not been heard.
7. The UPI QR with a real ID, and the amount format in the payer's app.

## First-phone-test checklist for tomorrow (in order of risk)

1. **HTTPS deploy.** Open the hosted Vercel URL in Chrome on the demo Android phone, not a LAN IP over HTTP. Sign in as Mylapore. Then, in order:
   - Settings opens;
   - the language switch works;
   - after a reload the UI stays in Tamil.
2. **Versions match.** Confirm the deployed voice function is the round-4 one: "enna expire aagudhu" must answer with a list, not add an item. Apply migrations 0015–0018 first, then deploy, then reseed (`--reset-demo`) on demo day.
3. **Microphone.**
   - Hold to talk: "Bill 1, rendu kilo sakkarai". It should be sent once.
   - Deny the mic permission once, then allow it in site settings and check recovery.
4. **Hands-free thresholds, in a room as loud as the venue.** Toggle hands-free on.
   - 30 s of silence and background chatter: nothing is sent and the state line stays "கேட்கிறேன்".
   - Speak at counter distance: the line is sent, and the reply is **not** re-captured. Watch for a second request.
   - Play loud TV or music: count the false sends.
   - Hold-to-talk while hands-free is on: sent exactly once.
   - Double-tap "Asleep — tap to wake": the mic indicator must go off when you toggle off (fix 1).
   - Lock the phone, come back: hands-free is off.
   - Say "Bill 1 close", then speak during the 5 s countdown: it is ignored. "UPI vandhachu" afterwards: paid.
5. **Confirm flows.**
   - "Surf rate 62", then "seri": the rate is set. Undo puts ₹60 back.
   - Bill an item, then say "rendu 20 rupees": a Yes/No card must appear, with no silent change (fix 5).
   - Say "seri" with nothing pending: nothing happens.
6. **Camera.** Stock → Scan item.
   - The rear camera opens.
   - A stocked pack plus "idha add panniko, pathu vandhu iruku" gives a receipt with Undo.
   - An unstocked pack gives the new-item card. "onnu 50 rs" fills the rate, and "seri" creates the item.
   - Double-tap Confirm: only one item appears in Stock (fix 2).
   - Close the camera: the camera indicator goes off.
   - Note the photo latency, and watch whether it gets near 18 s.
7. **Expiry.** "maal aaya, pathu chhota Surf, expiry naalaikku", then Undo. Stock must show Surf's previous date, not tomorrow (fix 4).
8. **TTS language.** Tamil UI: the echo and the client lines are spoken in Tamil (Sarvam). Switch to Hindi and say "kya expire ho raha hai". Switch to English. Check that the browser fallback voice exists if Sarvam is slow.
9. **UPI QR with the real ID.** Settings → UPI ID, then save the real VPA. The demo warning must disappear. Close a ₹1–₹10 bill and scan the QR with GPay or PhonePe from another phone. Check that the payee name and the amount are right. Do not complete large payments.
10. **Fallback drill.** Switch hands-free off and run the whole README rehearsal with hold-to-talk only.
