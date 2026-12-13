# Independent review: `round3-finale` (base `3cec970`)

Reviewer did not write this code. Worktree `/home/claude/repo/wt-finale`. Nothing pushed.

## Verdict

**OK for the finale, with the fixes below and the go-live checklist in `handoff-integration.md` §4.**
I applied migrations 0009, 0010 and 0011 to a real PostgreSQL 16 server, together with every earlier
migration, and called the functions. All of them applied cleanly, twice in a row (so they are
idempotent). `close_bill`, `place_order`, `adjust_stock` and `get_briefing` returned correct results,
and RLS and grants behaved as intended. I found no SQL defect.

The voice pipeline is solid on ordinary bills: no adversarial transcript I tried added a wrong item.
I found one gap and fixed it: a bill number spoken just before an order code lost the pickup.

The client close-and-pay flow had three real defects. I fixed all three, with tests:
- a stalled network could hang the close sheet;
- "Undo close" after the countdown reported "Undone" for a bill that was already closed;
- a countdown could fire on the next owner's bills after a sign-out.

What is left are risks, not blockers. The biggest one is that other RPCs awaited by voice (pickup,
order ready, receive stock) still have no timeout.

Tests: 459 → **467** passing (24 files). `npm ci`, `npm run typecheck`, `npm run lint` and
`npx expo export -p web` (to `/tmp/webexport2`) all pass on the final commit.

## Defects found and fixed (5 commits on `round3-finale`)

| Commit | File:line | Defect | Regression test |
|---|---|---|---|
| `32a3410` | `supabase/functions/_shared/lang/prenormalise.ts:335-362` (`joinOrderCodes`) | Saying "Bill 2, 4 8 2 1 pickup" (and "Bill 1, …", "Bill 3, Maggi 2, 4 8 2 1 pickup") ran the bill number into the code digits. The run became 5 digits, so it was never joined, and the pickup was lost: only `switch_bill` came back, and the rest went to the LLM. Fix: when a run is longer than 4 digits, keep the 4 digits next to the order/ready/pickup word. Drop leading tokens when that word follows the run, or trailing tokens when it comes before. Runs with no context word are untouched. | `lang.test.ts` "keeps the 4 digits next to the context word…" (3 positive cases + 7 adversarial ones that must stay untouched); `pipeline.test.ts` "adversarial order codes (review)" (2) |
| `d759d61` | `src/owner/voiceActions.ts:77,169-177`, `src/owner/ownerVoice.ts:135-139` | After a voice "Bill N close", the counter's Undo stays visible. Once the 5 s window ran out, tapping it called `closeFlow.undo()`, ignored the `false` it returned, and showed **"Undone"**, but the bill was already closed on the server and stock was gone. Now `undoClose()` returns a boolean, and the Undo action throws "Bill N is already closed". The counter then shows "Could not undo: Bill N is already closed". | `voiceActions.test.ts` "Undo after the countdown ran out fails loudly…" |
| `57f29e1` | `src/owner/closeFlow.ts:19-46,128-150,176` | supabase-js RPCs have no timeout. A stalled `close_bill` left the sheet on "Closing Bill N…", a phase with **no Back/Done button**. A spoken "cash" awaited the close and kept the talk dock `busy` for good. Close and `mark_bill_paid` now give up after 15 s. The sheet goes back to "Retry close bill", which is safe because `close_bill` is idempotent on `client_bill_id`. If the stalled close lands later, the bill is shown as closed instead of leaving a Retry that fails with "Bill N is not open". | `closeFlow.test.ts`: 3 tests (close times out → retry works → late answer ignored; late answer after timeout shows closed; payment times out and can be retried) |
| `60194cf` | `src/owner/billStore.ts:206,216` | Signing out, or switching shop, during a countdown left the close timer running against the **next owner's** bill store. The old sheet reappeared after login, and its Retry closed whatever the new owner had on that bill number. `setBillScope` (only when the scope really changes) and `clearBillScope` now dismiss the close flow. | `billStore.test.ts` "sign-out or a shop switch during a voice close countdown cancels it" (fails without the fix, checked) |
| `576c6db` | `pipeline.test.ts` | Tests only (the pipeline-level regression for `32a3410`). | — |

## Defects or risks found and NOT fixed

| # | Where | What | Why not fixed |
|---|---|---|---|
| N1 | `src/owner/ownerVoice.ts:98-165` (`liveDeps`) | `pickup`, `markOrderReady`, `receive`/`unreceive` and `getBriefing` RPCs have no timeout either. On a stalled network a voice "4821 pickup" keeps the talk dock `busy` until a page reload. Bills survive a reload because they are kept in localStorage. | Same class as `57f29e1`, but spread over many call sites, and a reload recovers. A generic `withTimeout` in `callRpc` would do it. Debatable scope, so left as a note. **Rank 1 residual risk.** |
| N2 | `closeFlow.ts` + `billStore.closeBill` | During the 5 s countdown the bill stays open and active. A voice or tap edit in that window (for example "2 Maggi") lands on the bill being closed. `close()` sends the *current* lines, while the QR and the spoken "Bill N, ₹X" used the snapshot. The receipt (server result) is right, but the QR amount shown during the countdown is stale. Likewise, if the bill is cancelled and Bill N reopened within 5 s, the new Bill N is the one that gets closed. | Needs a product decision: block edits to a closing bill, or close the snapshot. |
| N3 | `closeFlow.ts:open()` | A second "Bill M close" during Bill N's countdown silently cancels N's close (N stays open, with no message). A second close while N is closed but unpaid drops N's payment step (N stays closed and unpaid in the DB). | Nothing is lost (N stays visible as open), so this is a UX change; noted. Rehearse one close at a time. |
| N4 | `0010_stock.sql:64` | `adjust_stock` refuses any negative delta that would take stock below 0. If stock was already negative (a sale of an out-of-stock item), "receive 10" then **Undo** fails with "only 7 in stock". I reproduced this in Postgres. | Fixing it needs a signature or semantic change (for example "may not go below min(old stock, 0)"). It is not on the rehearsal path: Surf 500 g has 13 in stock. |
| N5 | `fastpath.ts` / `match.ts resolveLineQuantity` | The fast path accepts gram quantities for pack goods: "Bill 2 Maggi 250 g" adds **4 × Maggi 70 g** at confidence 0.903 with no LLM. "2 3 Maggi" and "2 3 4 5 6 Maggi" add 2 Maggi. "make Maggi 2" / "Maggi 5 more" go to the LLM ("make" and "more" are not context words). | These are judgement calls and not on the demo script. Noted. |
| N6 | `prenormalise.ts` bill homophones | "bill for Ravi" switches to Bill 4. "Bill for 3 Parle-G" switches to Bill 4 and adds 3 Parle-G. This is by design (audit §3.1). | Intended. |
| N7 | `prenormalise.ts` order codes | "order 10 20 Maggi" joins to code 1020 and becomes a quantity clarification. "ready pannu 4 8 2 1" (ready word first, followed by "pannu") joins the code, but the segmenter does not read it as ready, so it also becomes a quantity clarification. In both cases no wrong item is added. | Rare phrasings; a clarification is safe. |
| N8 | `llm.ts`/`stt.ts` vs `src/lib/voice.ts` | Server worst case is 6 s STT + 4 s + 4 s LLM = 14 s, but the client aborts at 10 s. So the fallback model is effectively unreachable when STT is slow. `tool_choice` is still `'auto'` (audit 3.8 asked for `'required'` if Haiku accepts it). | Tuning, not a defect. |
| N9 | Security (note only) | **No rate limiting** on the `voice` function: any anonymous customer session can spend Sarvam/OpenRouter credit. The demo owner password is `EXPO_PUBLIC_*`, so it ships in the bundle (public by design, but anyone with the URL can sign in as the owner and close bills or adjust stock during the demo). `voice_events.raw_transcript` stores what was said. | Out of scope three days out. Rotate the demo password after the finale. |
| N10 | `catalogue-cache.ts:7` | Catalogue TTL is still 60 s (audit 3.11), so a new alias or price can take up to a minute to apply. | Not attempted on the branch. Reseed at least a minute before going on stage. |

## Security review of the new SQL and function

- 0010 / 0011 RPCs are `security definer`, `set search_path = ''`, check owner and own shop, and are
  revoked from `public, anon` and granted to `authenticated`. I checked this by running them: a
  customer gets `owner only`; another owner gets `not your shop` / `item not found in this shop`
  (the same answer for a missing item and another shop's item); `anon` gets `permission denied`.
- `sales_history`: RLS on. Owner 1 sees 806 rows, owner 2 sees 0, `anon` gets `permission denied`.
  `festivals` is readable by every signed-in user, which is harmless. Writes are service-role only.
- The `voice_events` insert grant and policy from 0003 cover the new columns (insert as
  `authenticated` with the new columns succeeded).
- Removing the pre-auth `{ spike: 'health' }` branch from `voice/index.ts` is an improvement: it leaked
  which secrets were set, and the model names, without authentication.
- I found no key in the repo or the bundle except the publishable anon key and the demo owner
  password (see N9). `.env.example` is the only tracked env file.

## What was actually executed vs only read

**Executed**
- PostgreSQL 16.15 (local `/usr/lib/postgresql/16`, Supabase uses 17). I stubbed only:
  - roles `anon`, `authenticated`, `service_role` (the last with `bypassrls`);
  - schema `auth` with an `auth.users` table and `auth.uid()`, which reads `request.jwt.claims` the way Supabase does;
  - publication `supabase_realtime`.

  The stubs and scripts are in `/home/claude/repo/review-sql/` (`stubs.sql`, `fixture.sql`,
  `exercise.sql`).
- All 11 migrations applied in order, then **all 11 applied a second time**: no errors.
- Users inserted into `auth.users` produced owner and customer profiles through the 0002 trigger.
- `place_order` (customer): pack line stored as `pcs`, loose line as `kg`.
- `close_bill` (owner): units are `pcs` / `kg`, totals are correct, and a replay with the same
  `client_bill_id` returns `created: false`.
- `mark_bill_paid`.
- `pickup_order` followed by `close_bill` with `p_order_id`: the order becomes `completed`.
- **0009 backfill:** I applied 0001–0008, closed a bill (stored unit `g`), then applied 0009: the row became `pcs`.
- **`adjust_stock`:**
  - +10 → 22 with the note trimmed;
  - −100 → `only 22 in stock`;
  - −10 (undo) → 12;
  - 0, null, 0.0004 → `delta must not be zero`;
  - another shop's item → `item not found in this shop`;
  - +2.5 kg on a loose item.

  The ledger rows were correct each time. The negative-stock undo case is N4.
- **`get_briefing`:**
  - Correct JSON shape. Jaggery is in `low_stock` and is the Pongal item: uplift 2.91, `last_year_qty` 56, normal fortnight 38.5, stock 4. Window 2026-01-10..16, 36 days away (on 13 Dec it will be 32).
  - Out-of-stock list for owner 2.
  - Yesterday's IST boundary checked with a UTC session: a bill at 23:50 IST yesterday counts, one at 00:01 IST today does not.
  - Runs in ≈8 ms with 60,000 history rows for one shop.
- Edge function entry `supabase/functions/voice/index.ts`: `tsc` strict with a temp tsconfig, a
  stub `Deno` namespace and a stub `jsr:` edge-runtime module → **0 errors** (before and after my
  changes). Every import in `_shared` (outside tests) is relative or one of `zod`, `fuse.js`,
  `@supabase/supabase-js`, all mapped in `supabase/functions/deno.json`. There are no `@shared/` or `@/`
  aliases in function code.
- About 60 adversarial transcripts through the real `runPipeline` against **shop 1's real seed
  catalogue and aliases** (fake Supabase client, mocked fetch with an LLM that returns nothing, so
  anything not resolved deterministically shows up as missing). Results are in the tables above. No
  wrong item was added on any path that did not need the LLM.
- Seed facts computed from the generators (`buildShopProducts`, `get_substitutes` logic read):
  - T. Nagar Fortune Sunflower 1 L: ₹174, **stock 0**. Substitutes in stock: Gold Winner 1 L ₹173 (19), Sundrop Heart 1 L ₹172 (20), Rice Bran 1 L ₹175 (30). All are in the same category, 1 L, and within the ±30 % price band of `get_substitutes`.
  - Jaggery: Mylapore 4 kg, T. Nagar 3 kg, reorder level 10 (low).
  - **0 pack rows above MRP**, no odd paise.
  - 26 loose rows sit above the loose "reference rate", by design (±5 %, documented in `handoff-client.md` §4).
  - Mylapore Surf 500 g is 13 and Surf 1 kg is 48, which matches rehearsal step 8.
- `npm ci`, `npm run typecheck`, `npm run lint`, `npm test` (467/467), `npx expo export -p web`.

**Only read (not executed)**
- Real Supabase: PostgREST argument binding, Realtime, the `--reset-demo` seed (about 175,800-row
  insert, timeouts), and integration tests (`npm run test:int`).
- Deno itself (`deno check`), deployment, Sarvam/OpenRouter, real TTS and microphone.
- React screens (`counter.tsx`, `orders.tsx`, `stock.tsx`, `CloseBillSheet.tsx`, `_layout.tsx`):
  I read them for logic only. No browser run was done in this review.

## Residual risks for a live demo, ranked

1. **Stalled venue Wi-Fi during pickup / ready / receive** (N1): the talk dock stays "busy" until a
   reload. Fallback: reload the page (bills persist), or use tap paths. Close and pay are now safe.
2. **Migrations / function deploy order**: deploy the function only after 0010, or every
   `voice_events` insert fails (non-fatal). Run `deno check` once before deploying. The SQL itself
   ran clean here on PG16.
3. **Seed on demo day** (`--reset-demo`): the large history insert has never run against hosted
   Supabase. Run it the evening before and again in the morning, and check that the briefing shows a
   "yesterday" line.
4. **Editing a bill during its 5 s close countdown** (N2), or a second close inside the window (N3).
   Script it as one close, then the payment, then the next command.
5. **Undo of a stock receipt on an item with negative stock** (N4). Stay with Surf 500 g as scripted.
6. **Fast-path quantity readings** (N5) and the client 10 s abort vs the 14 s server worst case (N8).
7. **Public demo owner password and no rate limit** (N9): anyone with the URL can act as the owner
   during the demo.

## Audit coverage

| Item | Status | Notes |
|---|---|---|
| 3.1 Bill to/too/for/won | **Done** | Homophones only directly after bill/bil/pil/beel. Keyterms include `Bill`. |
| 3.2 Order codes / voice pickup | **Done** | Digit joining (plus the bill-number fix in this review), `ready`/`redy`/"is" forms, `pickup_order` intent, dock on every tab, quantity cap 200 (receive cap 1000). |
| 3.3 "All 5 bills" on pickup | **Done** | Empty bill counts as free, pre-check before the RPC, per shop+user storage key, cleared on sign-out, Clear all, an order already on a bill is refused. |
| 3.4 Unmatched / mangled / native script | **Done** | Prenormaliser, Devanagari/Tamil transliteration, native aliases, rescue digest capped at 0.7, fixed clarification strings with ≥2 options. |
| 3.5 Receipt units | **Done** | 0009, executed including the backfill. `pkt`/`pc` labels on the client. |
| 3.6 Seed prices | **Done** (packs) / partial (loose) | No pack above MRP. Loose goods ±5 % may sit above the reference rate (documented choice). |
| 3.7 "sarkkarai" on screen | **Done** | Cleaned summary line, raw text small underneath. |
| 3.8 40 s hang | **Partial** | STT 6 s, LLM 4 s + 4 s, client 10 s abort. `tool_choice` still `auto`. Server worst case exceeds the client abort (N8). Close/pay RPC timeouts added in this review; other RPCs not (N1). |
| 3.9 HTTPS deploy | **Partial** | `vercel.json`, PWA manifest and icons, README steps. Not deployed. |
| 3.10 Close and pay taps | **Done** | Voice close with a 5 s Undo countdown and voice payment; sheet does not cover the dock. |
| 3.11 Smaller issues | **Partial** | Done: localised echo, TTS cancel on press, clarification speaks the question, keyterms, "N left" tag, `/dev` guarded (chunks still in the bundle). Not done: catalogue TTL (N10), `place_order` temp table (post-finale), customer "My orders". |
| F1 Voice robustness pack | **Done** (minor gaps) | §4.1–4.4, 4.7 done. §4.5: keyterms done; function warm-up request, per-shop `language_code` and `language_probability` not done. Mic pre-warm exists. |
| F2 Demo-blocker fixes | **Done** | See 3.3, 3.5–3.8, 3.11. |
| F3 Hands-free order loop | **Done** | Ready, pickup, close countdown, cash/UPI/credit by voice, "paid" asks. Bugs fixed in this review: Undo-after-close, stall, scope. |
| F4 Fast path | **Done** | Zero LLM calls for locked items. See N5. |
| F5 Stock tab + voice stock | **Done** | `adjust_stock` executed. Owner `query_stock` with exact counts, `receive_stock` with read-back and Undo (see N4). |
| F6 Morning briefing | **Done** | `get_briefing` executed. ta/hi/en script built on the client. Native-speaker wording not reviewed. |
| F7 Festival warning | **Done** | Pongal uplift computed correctly in Postgres. History generator is deterministic and IST-aligned. Data is simulated and labelled as such. |

## Notes for whoever continues

- I left a local PostgreSQL 16 cluster under `/tmp/pg`, on socket `/tmp/pg` port 5544 (stopped at the
  end of this review). To re-run:

  ```bash
  createdb t; psql -f review-sql/stubs.sql
  # apply migrations in order
  psql -f review-sql/fixture.sql; psql -f review-sql/exercise.sql
  ```
- Nothing under `supabase/migrations/` was changed.
