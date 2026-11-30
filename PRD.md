# Annachikadai — Product Requirements Document

| | |
|---|---|
| **Product** | Annachikadai (voice-first shop app: Owner Mode + Customer Mode) |
| **Document status** | Draft v0.1 |
| **Last updated** | 30 November 2026 |
| **Owner** | Product |
| **Stage** | Pre-pilot (MVP definition) |

> *Annachi kadai* — Tamil for "elder brother's shop", the everyday name for the neighbourhood store run by someone you know.

---

## 1. Summary

India has roughly 13 million kirana stores, plus a long tail of local hardware, medical, stationery and general stores. Together they account for nearly 11% of GDP and 8% of the workforce. Only about 1.4 million are digitized, and close to 2 lakh have reportedly shut down as quick-commerce apps win the households that buy daily milk, weekly groceries and last-minute essentials.

These shops aren't losing on price. They're losing on **visibility**, and on three problems that come up every day:

1. **Billing is slower than selling.** At peak hours bills get skipped, so the shop has no sales records, no stock counts and no proof of who bought what.
2. **Stockouts are routine and festivals are a guess.** Owners run out of fast movers every week and get caught short before Diwali, Holi, Eid, Pongal and wedding season.
3. **Customers can't see in.** Shoppers don't want to walk over without knowing what's in stock or what it costs, and then stand in a queue.

**Annachikadai** is a voice-first app with two connected modes:

- **Owner Mode:** speak to bill (several customers at once), print a receipt and payment QR, and update inventory automatically. Each morning the owner hears a 30-second briefing. Reorders from distributors happen by voice, and advance orders arrive in an inbox.
- **Customer Mode:** ask by voice what a nearby shop has and what it costs, see substitutes and the total upfront, and place a takeaway order to skip the queue.

Both modes understand everyday mixed-language phrasing ("Fortune wala tel", "chhota Surf", "laal Parle"), so nobody needs an English catalogue.

**The core bet:** if billing by voice is faster than skipping the bill, every sale gets recorded. Once every sale is recorded, inventory, forecasting, reordering and customer-facing stock visibility all follow from it.

---

## 2. Problem Statement

### 2.1 Context

| Fact | Figure |
|---|---|
| Kirana stores in India | ~13 million |
| Digitized | ~1.4 million |
| Not digitized | ~11.6 million |
| Reported closures linked to quick commerce | ~2 lakh |
| Share of GDP / workforce (kirana + local retail) | ~11% / ~8% |

*Figures as provided in the product brief. They should be re-sourced and cited before external use.*

### 2.2 Problems in detail

**P1: Billing during the rush gets skipped.**
The owner's hands are busy weighing, packing and counting change. Typing items into a billing app (or even writing in a notebook) takes longer than the sale itself. Under pressure the bill is dropped. Consequences:
- No sales history, so the owner can't see what sells, when, or to whom.
- No stock ledger, so stock lives in the owner's memory.
- No record of credit (*udhaar*) or disputes.

**P2: Stockouts and festival misjudgement.**
Without sales data, reordering is reactive: the owner finds out an item is gone when a customer asks for it. Seasonal spikes (diyas and oil before Diwali, rakhis before Raksha Bandhan, colours before Holi, sevai and dates before Eid, sugarcane and jaggery before Pongal, return gifts in wedding season) are under-stocked, and the margin goes to whichever competitor or app had it.

**P3: Customers can't see the shop.**
Quick-commerce apps show stock, price and ETA before the customer commits. The local shop shows nothing until you're standing at the counter. Customers already send calls and WhatsApp voice notes to their shop ("bhaiya, 2 kilo aata aur ek Surf rakh dena"), but these are unstructured, easy to miss and impossible to track.

### 2.3 Why existing solutions don't fit

| Existing option | Why it falls short at the kirana counter |
|---|---|
| Typed billing / POS apps | Need hands and attention the owner doesn't have at peak, and depend on an English or structured catalogue |
| Notebook (*khata*) | No stock tracking, no analytics, no customer visibility |
| WhatsApp orders | Unstructured and unacknowledged. No link to stock or billing |
| Quick-commerce apps | Compete with the shop rather than serving it |
| Distributor sales reps | Periodic visits, phone calls and last-minute orders, with no demand data |

---

## 3. Goals and Non-Goals

### 3.1 Product goals

| # | Goal | Measured by |
|---|---|---|
| G1 | Make billing by voice faster than skipping the bill | Share of daily sales billed in-app; time per bill |
| G2 | Keep an inventory the owner trusts, with no manual counting | Stock-count drift on spot checks; briefing engagement |
| G3 | Cut stockouts, especially before festivals | Weekly stockout incidents vs. control shops |
| G4 | Make the shop visible and orderable from home | Customer stock checks, advance orders, repeat use |
| G5 | Work for owners and customers with little formal education or English | Task success by literacy and language segment |

### 3.2 Business goals (pilot phase)

- Prove a habit: owners still billing through the app at day 90.
- Show a measurable gap in stockouts and sales between pilot and matched control shops over one festival season.
- Validate at least one revenue path (see §14 Open Questions) without charging pilot shops.

### 3.3 Non-goals (MVP)

- Home delivery logistics. Customer Mode is **takeaway / pick-up only**.
- A marketplace that ranks shops against each other on price.
- Full accounting, GST filing or tax returns. GST-compliant invoice fields are in scope; filing is not.
- Lending or credit products.
- Hardware we make ourselves. We support commodity Android phones and Bluetooth thermal printers.
- Pharmacy-specific compliance (prescriptions, schedule drugs). Medical stores can use the app for general goods only in the MVP.

---

## 4. Users and Personas

### 4.1 Primary: shop owner

**Murugan, 48, kirana owner, Madurai.**
- Runs a 250 sq ft shop with his wife and one helper. About 900 products.
- Speaks Tamil, gets by in Hindi with distributors, reads a little English (brand names).
- Uses WhatsApp, PhonePe and YouTube on a ₹9,000 Android phone.
- Peak hours are 7–10 am and 6–9 pm, with 4–6 customers at the counter at once.
- Keeps credit in a notebook and stock in his head.
- Pain: "By the time I write the bill, the next three people are shouting."

**Variants to design for:** hardware shop owner (bulk and loose items, many variants by size); stationery shop near a school (seasonal spikes at term start); general store in a Bengali- or Hindi-speaking area; second-generation owner (younger, more digital, still time-poor).

### 4.2 Secondary: customer (household)

**Lakshmi, 35, homemaker, regular at Murugan's shop.**
- Buys milk daily, groceries weekly, and essentials at the last minute.
- Has a Blinkit or Zepto app installed but prefers the local shop for trust, credit and loose items.
- Comfortable with voice notes, less so with typing in English.
- Wants to know: "Is it there? How much? Can I just come and pick it up?"

### 4.3 Tertiary: distributor / supplier

**Rakesh, FMCG distributor serving ~300 shops.**
- Gets orders by phone calls, sales-rep visits and last-minute WhatsApps.
- Wants clear, structured, timely orders and earlier visibility of festival demand.

### 4.4 Other stakeholders

- **Shop helper / family member:** may bill on the owner's phone or a second device. Needs a role with limited permissions.
- **Field onboarding agents:** help with day-one setup during the pilot.

---

## 5. Key User Journeys

### J1. Owner bills two customers at once (peak hour)
1. Owner presses and holds the talk button (or uses a wired or Bluetooth earphone button): "**Bill 1** — do kilo aata, ek Fortune wala tel, chhota Surf."
2. The app shows Bill 1 in its colour, with three lines and a running total. It speaks back a short confirmation: "Bill 1, teen item, ₹412."
3. Second customer: "**Bill 2** — laal Parle chaar, ek Amul doodh."
4. Back to the first customer: "Bill 1 — ek Maggi aur add karo."
5. "Bill 1 **close**." A receipt prints, a UPI QR with the exact amount appears, and payment is captured (UPI / cash / credit). Stock is decremented.

### J2. Morning briefing (opening the shutter)
1. At the time the owner set (e.g., 6:45 am) the phone plays a 30-second voice briefing in the owner's language:
   > "Good morning. Yesterday you sold ₹8,420 across 63 bills. Three items are running low: Aashirvaad aata, Amul butter and Parle-G. Diwali is in 18 days. Last Diwali, diyas and deepam oil sold three times the normal amount. Shall I order 200 diyas and 20 litres of oil from Sri Murugan Agencies?"
2. Owner says "**Haan, order karo**" or "Oil only 15 litres". The order is drafted, read back and sent on confirmation.

### J3. Voice reorder to a distributor
1. "Ravi Agencies ko order — 10 Surf chhota, 5 Fortune litre, 2 dabba Parle-G."
2. The app matches these to the distributor's catalogue, reads back the order with estimated cost, and sends it on "send" (WhatsApp, distributor portal, or the supplier app).
3. Distributor confirmation and delivery ETA appear in the owner's orders view. Goods received can be confirmed by voice ("Ravi ka maal aa gaya"), which adds to stock.

### J4. Advance order from a customer
1. Customer (Customer Mode): "Murugan store mein do kilo chawal aur ek Clinic Plus hai?" The app answers from live stock with prices. If something is out of stock, it suggests a substitute ("Clinic Plus nahi hai, Sunsilk hai ₹4 zyada").
2. Customer places a takeaway order and sees the total. She gets an **Order ID** (short and speakable, e.g., "**K-47**").
3. The owner's inbox shows the order. During a quiet hour he packs it and says "**K-47 ready**". The customer is notified.
4. At the counter the customer says "K-47". The owner says "**Bill K-47**" and the bill is loaded, closed and paid.

### J5. Day-one setup
1. Owner downloads the app and picks a language and shop type.
2. The app pre-loads a **starter catalogue** of common SKUs for that shop type and region, with MRPs.
3. Owner photographs shelves and distributor invoices, and the app proposes items and prices. Owner confirms in bulk by voice ("sab theek hai", "Surf ka rate 10 rupaye").
4. Opening stock: owner gives rough counts for top items by voice, or accepts "unknown", which is learned from sales and purchase entries over time.
5. The first bill can be made within **15 minutes** of install.

### J6. Unknown item at the counter
1. "Bill 1 — ek Gold Winner 500 ml" (not in catalogue).
2. The app adds a provisional line, "Gold Winner 500 ml — rate?" Owner says "nabbe rupaye" (₹90).
3. The item is created with that rate, flagged for later review, and the bill continues without interruption.

---

## 6. Functional Requirements

Priority: **P0** = MVP must-have; **P1** = pilot, needed before the festival season; **P2** = post-pilot.

### 6.1 Owner Mode: voice billing

| ID | Requirement | Priority |
|---|---|---|
| OB-1 | Push-to-talk capture via on-screen button, earphone or headset button, and volume-key mapping. No always-listening wake word in MVP (noise and privacy). | P0 |
| OB-2 | Multiple concurrent open bills (at least 5), addressed by spoken number ("Bill 1", "Bill 2"). Each bill has a distinct colour and large number on screen. | P0 |
| OB-3 | **Sticky bill context:** after "Bill 1", subsequent utterances without a bill number go to Bill 1 until another bill is named or the bill is closed. The active bill is always shown in large type. | P0 |
| OB-4 | Parse item, quantity, unit and variant from a single utterance with several items ("do kilo aata, ek Surf chhota, teen Parle"). | P0 |
| OB-5 | Prices come from the **shop's own rate list**, not MRP, unless no shop rate exists. | P0 |
| OB-6 | Support loose and weighed goods (kg, g, litre, "paav", "aadha kilo", "₹20 ka") and pack-based goods. | P0 |
| OB-7 | Spoken corrections without touching the screen: "last wala hatao", "Surf hatao", "aata teen kilo karo", "Bill 2 cancel". | P0 |
| OB-8 | Short audio echo after each utterance (bill number, item count, total) plus a visual line-by-line display. Echo length and volume are configurable, and the echo can be turned off. | P0 |
| OB-9 | **Low-confidence handling that never blocks:** uncertain lines are added with a visible "?" marker and best-guess item. The owner can confirm or fix with one tap or one phrase, or later from a review queue. The app asks a spoken question only if it can't produce a guess at all. | P0 |
| OB-10 | Unknown items create provisional catalogue entries with a spoken rate (J6). | P0 |
| OB-11 | Close bill by voice ("Bill 1 close" / "total") → print receipt, show payment QR, record payment mode. | P0 |
| OB-12 | Payment modes: UPI (dynamic QR with exact amount), cash, credit (*udhaar*, against a named customer), split. | P0 (credit P1) |
| OB-13 | Discounts and round-off by voice ("das rupaye kam", "round off"). | P1 |
| OB-14 | **Quick-sale fallback:** "₹50 ka saamaan" records a sale by amount only, so even the fastest sale is logged. Flagged as un-itemized for inventory. | P0 |
| OB-15 | Tap and type fallback for every voice action. | P0 |
| OB-16 | Helper role: can bill, cannot edit rates, delete bills or see reports. | P1 |
| OB-17 | Billing by Order ID ("Bill K-47") loads a packed advance order. | P0 |
| OB-18 | Returns and exchanges by voice ("Bill 12 se ek Surf wapas"). | P1 |

### 6.2 Owner Mode: receipts and payments

| ID | Requirement | Priority |
|---|---|---|
| RP-1 | Print to common 58 mm / 80 mm Bluetooth ESC/POS thermal printers. | P0 |
| RP-2 | Digital receipt via WhatsApp or SMS link as an alternative or addition to print. | P0 |
| RP-3 | Receipt in the shop's chosen language, with an option to include GSTIN and tax breakdown. | P0 (GST fields P1) |
| RP-4 | Dynamic UPI QR on the phone screen (and optionally printed) with the exact amount. Automatic payment confirmation where the payment provider supports it. | P0 |
| RP-5 | End-of-day cash, UPI and credit totals, read out on request ("aaj ka hisaab"). | P0 |

### 6.3 Owner Mode: inventory

| ID | Requirement | Priority |
|---|---|---|
| IN-1 | Every closed bill decrements stock per item. Returns increment. | P0 |
| IN-2 | Goods received (from distributor order or manual "maal aaya") increments stock. Invoice photo capture is supported. | P0 (photo P1) |
| IN-3 | Stock can be "unknown" for an item and still be billed. Confidence improves as purchases and sales are logged. | P0 |
| IN-4 | Low-stock thresholds, set automatically from sales velocity and lead time, with owner override. | P0 |
| IN-5 | **Voice spot checks:** occasional short prompts ("Fortune 1 litre kitne bache hain?") during quiet hours to correct drift. At most 3 per day. | P1 |
| IN-6 | Shrinkage and adjustment logging ("do packet kharab", "chooha kha gaya"). | P1 |
| IN-7 | Inventory accuracy indicator per item and overall (e.g., "high / medium / low confidence"), shown to the owner and used to decide what customers see (see CM-3). | P1 |
| IN-8 | Batch and expiry tracking for perishable and dated goods. | P2 |

### 6.4 Owner Mode: morning briefing

| ID | Requirement | Priority |
|---|---|---|
| MB-1 | Daily voice briefing, 30 seconds or less by default, at an owner-set time, in the owner's language. Plays without unlocking (notification-triggered). | P0 |
| MB-2 | Content, in priority order: (a) items out of or nearly out of stock, (b) festival or seasonal demand in the next 2–4 weeks with last year's comparison, (c) pending advance orders, (d) yesterday's sales total and bill count, (e) distributor deliveries due. | P0 (b with history P1) |
| MB-3 | Every recommendation is actionable by voice ("order karo", "skip", "sirf aadha"). | P0 |
| MB-4 | Festival calendar is regional and editable (Diwali, Holi, Eid, Pongal, Onam, Durga Puja, Raksha Bandhan, Ganesh Chaturthi, Christmas, local temple festivals, school term start, wedding season). | P1 |
| MB-5 | In the first season, before the shop has a year of history, use regional and category priors and say so ("shops like yours usually sell…"). | P1 |
| MB-6 | Owner can say "aur batao" for detail, or "chup" to skip. A text summary is available in-app. | P0 |

### 6.5 Owner Mode: distributor ordering

| ID | Requirement | Priority |
|---|---|---|
| DO-1 | Owner keeps a list of their distributors (name, phone, categories / brands supplied). | P0 |
| DO-2 | Voice order to a named distributor, matched to that distributor's catalogue where available, otherwise to the shop catalogue. | P0 |
| DO-3 | Read-back and explicit "send" confirmation before anything leaves the phone. | P0 |
| DO-4 | Delivery channels: (a) structured WhatsApp message to the distributor (MVP default), (b) distributor web portal / app for connected suppliers. | P0 (a), P1 (b) |
| DO-5 | Order status: sent, acknowledged, dispatched, received. Partial receipt is supported. | P1 |
| DO-6 | Suggested reorder quantities from velocity, lead time and upcoming festivals. | P1 |

### 6.6 Owner Mode: advance order inbox

| ID | Requirement | Priority |
|---|---|---|
| AO-1 | Inbox of customer orders with Order ID, customer name, items, requested pick-up time and status. | P0 |
| AO-2 | Short, speakable Order IDs (letter + 2–3 digits, unique per shop per day, avoiding confusable pairs). | P0 |
| AO-3 | Owner actions by voice: "K-47 accept", "K-47 mein Surf nahi hai, Rin de do" (substitute, customer notified to approve), "K-47 ready", "K-47 cancel". | P0 |
| AO-4 | Stock is soft-reserved for accepted orders. | P1 |
| AO-5 | **Voice-note intake:** WhatsApp voice notes or messages forwarded into the app become draft orders the owner confirms. | P1 |
| AO-6 | Quiet-hour packing suggestion ("4 orders waiting, sab abhi pack kar sakte ho"). | P2 |

### 6.7 Customer Mode

| ID | Requirement | Priority |
|---|---|---|
| CM-1 | Find and follow nearby participating shops (location, shop name, or the owner's shared link / QR at the counter). | P0 |
| CM-2 | Ask by voice or text: "Is X available?", "How much is X?", "What do you have for Y?". | P0 |
| CM-3 | Show availability with honesty: "In stock" only when inventory confidence is high; otherwise "Usually available — confirm with order". Never show exact stock counts. | P0 |
| CM-4 | Out-of-stock substitution suggestions (same category, similar size and price), with the price difference shown. | P0 |
| CM-5 | Takeaway order with total upfront, pick-up time slot and Order ID. | P0 |
| CM-6 | Notifications: accepted, substitution proposed, ready, cancelled. | P0 |
| CM-7 | Reorder previous basket by voice ("pichhli baar wala"). | P1 |
| CM-8 | Pay at pick-up (MVP). Prepay via UPI is optional and shop-controlled. | P0 (prepay P1) |
| CM-9 | Customer sees only shop-public information: items, prices, availability band, hours. Never other customers' data. | P0 |
| CM-10 | Works as a lightweight web link (no install) for first-time customers, with the app for regulars. | P1 |

### 6.8 Shared: language understanding

| ID | Requirement | Priority |
|---|---|---|
| LU-1 | Launch languages: Tamil, Hindi, plus English brand names. Code-mixing within a sentence is supported from day one. | P0 |
| LU-2 | Next languages: Bengali, Telugu, Kannada, Marathi, Malayalam, Gujarati. | P1–P2 |
| LU-3 | **Shop-level lexicon:** learns each shop's own names for items ("laal Parle", "chhota Surf", "Fortune wala tel", "neela Rin") from corrections and confirmations. | P0 |
| LU-4 | Shared regional lexicon seeded from pilot data (colours, sizes, local nicknames, number words in each language). | P1 |
| LU-5 | Numbers and units across languages and mixed forms ("do", "rendu", "2", "dedh", "paav", "half"). | P0 |
| LU-6 | Speaker-agnostic. No voice enrolment needed. Owner, helper and family should all work. | P0 |

### 6.9 Day-one onboarding and catalogue setup

Onboarding is the second biggest risk (§11). A shop carries 500–2,000 products at its own rates. **Target: first real bill within 15 minutes; 80% of the shop's daily sales value covered within 7 days, with no long typing session.**

| ID | Requirement | Priority |
|---|---|---|
| OS-1 | Starter catalogue by shop type and region (e.g., top 300–500 SKUs for a South Indian kirana), with brand, pack size, MRP and local aliases. | P0 |
| OS-2 | Bulk rate confirmation by voice: "sab MRP pe", "sab pe do rupaye kam", or per-category rules. | P0 |
| OS-3 | Shelf photo → proposed item list (owner confirms). | P1 |
| OS-4 | Distributor invoice photo → items, pack sizes, purchase prices and quantities (also seeds stock). | P1 |
| OS-5 | **Learn-as-you-sell:** unknown items captured during billing (J6) become catalogue entries, so the catalogue builds itself from real sales. | P0 |
| OS-6 | Opening stock is optional. Owner can set rough counts for top items by voice or leave it unknown. | P0 |
| OS-7 | Assisted onboarding by a field agent during the pilot (in-person, ~30 minutes). | P0 (pilot) |
| OS-8 | Import from an existing billing app's export (CSV) where present. | P2 |

### 6.10 Reports (owner)

| ID | Requirement | Priority |
|---|---|---|
| RE-1 | Voice-first answers: "aaj kitna bika?", "is hafte Surf kitna gaya?", "kis ka udhaar baaki hai?". | P0 (sales), P1 (others) |
| RE-2 | Simple visual summaries (daily sales, top items, credit outstanding) for owners who want them. | P1 |
| RE-3 | Export of sales and stock (PDF / CSV) for accountants or loans. | P2 |

---

## 7. Voice Interaction Design Principles

These are the main defence against the top risk (§11.1).

1. **Push-to-talk, not always-on.** At a noisy counter, an explicit press removes most false triggers and makes it clear which audio belongs to which bill. Support wired / Bluetooth earphone buttons and a mappable hardware key so the owner can trigger it without looking.
2. **Close-talk microphone first.** Recommend (and in the pilot, supply) a cheap wired or Bluetooth earpiece or a clip mic. A mouth-to-mic distance of a few centimetres matters more than any model improvement.
3. **Never stop the sale.** The app should guess, mark and move on. Fixes happen with one phrase or one tap, or later in a review queue. A spoken question back to the owner is a last resort.
4. **Bill number is loud and visible.** Large coloured badge for the active bill; audio echo starts with the bill number. A bill switch is never inferred from content, only from a spoken or tapped bill number.
5. **Echo short, show full.** Audio confirms count and total ("Bill 1, teen item, ₹412"); the screen shows every line. The owner can glance at it while packing.
6. **Learn the shop's words.** Every correction updates the shop lexicon so the same mistake shouldn't happen twice.
7. **Graceful degradation.** If voice recognition is unavailable (offline, model failure), fall back instantly to the tap catalogue with recent and frequent items on top.
8. **Same grammar everywhere.** "<Target> <action> <details>" works for bills ("Bill 2 close"), orders ("K-47 ready") and suppliers ("Ravi ko order…").

### 7.1 Command vocabulary (MVP, Hindi examples; equivalents in each launch language)

| Intent | Example utterances |
|---|---|
| Open / switch bill | "Bill 1", "Bill do", "naya bill" |
| Add items | "do kilo aata, ek Surf chhota" |
| Change quantity | "aata teen kilo karo" |
| Remove | "last wala hatao", "Surf hatao" |
| Discount | "das rupaye kam", "round off" |
| Close | "Bill 1 close", "total karo" |
| Credit | "Lakshmi ke khate mein" |
| Cancel | "Bill 2 cancel" |
| Advance order | "K-47 ready", "Bill K-47" |
| Reorder | "Ravi Agencies ko order…" |
| Query | "aaj ka hisaab", "Surf kitna bacha?" |

---

## 8. Non-Functional Requirements

| Area | Requirement |
|---|---|
| **Latency** | Line appears on screen ≤1.0 s (p50) / ≤2.0 s (p95) after the owner releases push-to-talk. Bill close to receipt print ≤3 s. |
| **Accuracy** | See §10 targets. Measured per line item (right item, quantity, unit) and per bill (right bill). |
| **Noise robustness** | Validated against recorded counter audio: traffic, ceiling fans, pressure cookers next door, TV, several customers talking. |
| **Offline** | Billing, receipts, cash payment and inventory work fully offline. Data syncs when connectivity returns. Customer queries need connectivity and show "last updated" time. |
| **Devices** | Android 9+, 3 GB RAM, ~₹8,000–12,000 phones. App size target ≤40 MB. iOS out of MVP scope for owners (Customer Mode via web link covers iPhone users). |
| **Battery and data** | One full trading day (~14 h) of use on a typical device with one charge. Under 100 MB mobile data per month for Owner Mode at typical volume. |
| **Printers** | Certified list of common 58 mm / 80 mm Bluetooth thermal printers. |
| **Reliability** | No bill is ever lost: local write before any network call. Crash-safe recovery of open bills. |
| **Security** | Device PIN or biometric for owner role. Encrypted local storage. Role-based access for helpers. |
| **Privacy and compliance** | Comply with India's Digital Personal Data Protection Act, 2023: consent, purpose limitation, data minimisation, deletion on request. Audio is processed for recognition and **not stored by default**. Opt-in audio retention for model improvement, clearly explained in the owner's language. Customer data is visible only to the shop it was shared with. |
| **Payments** | Use licensed payment aggregators / UPI providers. The app never holds customer funds. |
| **Accessibility** | Large type, high contrast, colour plus number (never colour alone) for bill identity, and full voice navigation for low-literacy users. |

---

## 9. System Overview (high level)

```
 ┌──────────────── Owner phone ─────────────────┐       ┌──── Customer phone / web ────┐
 │ Push-to-talk → On-device / edge ASR          │       │ Voice / text query           │
 │            → Intent + item resolver          │       │ Shop browse, orders          │
 │              (shop lexicon, catalogue)       │       └──────────────┬───────────────┘
 │ Bills · Inventory ledger · Local DB (offline)│                      │
 │ Printer (BT) · UPI QR                        │                      │
 └───────────────┬──────────────────────────────┘                      │
                 │ sync                                                │
        ┌────────▼────────────────────────────────────────────────────▼───────┐
        │ Cloud: shop catalogue & rates · inventory snapshot · orders · auth  │
        │ Forecasting & festival engine · briefing generator (TTS)            │
        │ Regional lexicon · distributor connectors (WhatsApp, portals)       │
        └─────────────────────────────────────────────────────────────────────┘
```

**Key design decisions:**
- **The shop's own catalogue and lexicon decide what an item is.** Speech recognition proposes text; a resolver ranks candidates using the shop's own catalogue, aliases, recent bills and the active bill. This constrained matching is the main accuracy lever.
- **Local-first ledger.** Bills and stock movements are an append-only event log on the device, synced to the cloud. Inventory = opening stock + receipts − sales ± adjustments.
- **Customer availability is derived, not live.** The customer-facing view is built from the synced inventory snapshot plus a confidence band, so customers aren't told something is in stock based on a number the app doesn't trust.

### 9.1 Core data entities

| Entity | Key fields |
|---|---|
| Shop | id, name, type, languages, location, hours, GSTIN (opt.), settings |
| Item | id, shop_id, canonical name, brand, pack size, unit, shop rate, MRP, category, aliases[], is_provisional |
| StockEvent | id, item_id, delta, type (sale / receipt / return / adjustment / spot_check), source_ref, timestamp |
| Bill | id, shop_id, bill_slot (1–n), status, lines[], total, discount, payment_mode(s), customer_ref (opt.), order_ref (opt.) |
| BillLine | item_id, qty, unit, rate, confidence, was_corrected |
| AdvanceOrder | order_code (e.g., K-47), shop_id, customer_id, lines[], status, pickup_slot, substitutions[] |
| Customer | id, name, phone, credit_balance (per shop), consent flags |
| Distributor | id, name, phone, channel, catalogue_ref |
| SupplierOrder | id, distributor_id, lines[], status, expected_date |
| FestivalEvent | name, region, date, linked categories |

---

## 10. Success Metrics

Targets below are **starting hypotheses**, to be calibrated in the first 4 weeks of the pilot.

### 10.1 North-star metric
**Share of the shop's daily sales value billed through the app**, measured against owner-reported daily takings (cash + UPI). If the habit doesn't stick, nothing downstream works.

### 10.2 Metric tree

| Layer | Metric | Initial target |
|---|---|---|
| **Habit (gate)** | Share of daily sales billed in-app | ≥60% by week 8 |
| | Owner retention: still billing ≥5 days/week at day 90 | ≥50% of onboarded shops |
| | Peak-hour usage: share of bills created 7–10 am / 6–9 pm | Tracks overall share (no peak-hour drop-off) |
| **Billing speed** | Median time per line item (utterance → line on screen) | ≤3 s |
| | Median time from first item to bill close (5-item bill) | ≤30 s |
| | Peak-hour queue length (observed, pilot vs. control) | −30% |
| **Voice accuracy** | Line-item error rate (wrong item / qty / unit, after no correction) | ≤3% |
| | Wrong-bill assignment rate | ≤0.5% |
| | Correction rate (lines the owner had to fix) | ≤10% at week 1 → ≤5% at week 8 |
| | Taps per bill during peak | Median 1 (the close/confirm) |
| **Inventory** | Stock drift on spot checks (abs. difference / actual) | ≤10% for top 100 items |
| | Briefing engagement (played ≥20 s) | ≥60% of days |
| | Briefing recommendation acceptance | ≥30% |
| **Stockouts** | Weekly stockout incidents on top 100 items, pilot vs. control | −40% |
| | Festival-item stockouts in the 2 weeks before the festival | −50% |
| **Customer side** | Customers per shop using stock checks or orders monthly | ≥25 by month 3 |
| | Advance orders per shop per week | ≥10 by month 3 |
| | Customer repeat use within 30 days | ≥40% |
| **Business outcome** | Pilot shop sales growth vs. matched control over the season | Positive, statistically meaningful |
| | Shop survival / closure rate vs. control (12-month follow-up) | Lower closures |
| **Onboarding** | Time from install to first real bill | ≤15 min (median) |
| | Share of daily sales value covered by catalogue at day 7 | ≥80% |

### 10.3 Guardrail metrics
- Customer complaints about wrong availability ("app said in stock, it wasn't").
- Wrong-amount bills reported by customers.
- Owner-reported "app slowed me down" in weekly check-ins.
- Crash-free sessions ≥99.5%.

---

## 11. Risks and Mitigations

### 11.1 Top risk: voice accuracy at a noisy, multilingual counter

**Failure chain:** misheard items or mixed-up bills → owner has to stop and tap during the rush → owner abandons speak-to-bill within days → stock count stops matching shelves → customers get wrong availability → owner stops trusting the briefings. **The whole product depends on this not happening.**

| Mitigation | Detail |
|---|---|
| Close-talk mic + push-to-talk | Supply an earpiece in the pilot; make hardware-button triggering the default. |
| Constrained, catalogue-aware resolution | Match against the shop's ~1,000 items, not open vocabulary. Use bill context and recent sales as priors. |
| Shop-specific lexicon learning | Every correction teaches the shop's own words. |
| Non-blocking uncertainty | Mark "?" and keep going; review queue for quiet hours. |
| Explicit bill switching only | Bill number must be spoken or tapped. Large colour-coded badge; audio echo leads with the bill number. |
| Pre-pilot noise benchmark | Collect and label real counter audio (with consent) from 10–20 shops across 2 languages before the pilot. Ship only if the line-item error rate on that set meets target. |
| Quick-sale fallback | Even when itemizing fails, the sale amount is still captured. |
| Early-warning telemetry | Daily correction rate and abandoned-bill rate per shop. Field agents call shops whose rates spike. |

### 11.2 Second risk: day-one setup

| Mitigation | Detail |
|---|---|
| Starter catalogue | Pre-loaded common SKUs per shop type and region, with MRPs and aliases. |
| Bulk voice rate rules | "Sab MRP pe", per-category rules. |
| Photo capture | Shelves and distributor invoices. |
| Learn-as-you-sell | Catalogue fills from real billing; no need to be complete on day one. |
| Assisted onboarding | Field agent visit in the pilot. |

### 11.3 Other risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Inventory drift from unbilled sales, theft, spoilage | High | High | Spot checks, adjustments, confidence bands, conservative customer-facing availability |
| Customers don't adopt Customer Mode | Medium | Medium | Counter QR / link, WhatsApp-shareable shop page, owner-driven invites; value of Owner Mode doesn't depend on it |
| Distributors don't connect | Medium | Low (MVP) | WhatsApp structured message works with zero distributor effort |
| Festival forecast wrong in season 1 (no history) | High | Medium | Regional priors labelled as such; owner always decides quantity |
| Low-end device performance | Medium | High | Device test matrix; lightweight on-device models with cloud fallback |
| Connectivity gaps | High | Medium | Local-first architecture; offline billing |
| Privacy concerns about a "listening" app | Medium | High | Push-to-talk only, no default audio retention, clear consent in owner's language |
| Competitive response (quick-commerce, existing billing apps, distributor apps) | Medium | Medium | Focus on voice + multi-bill + local language, which typed apps don't serve well |
| Unit economics (ASR / TTS cloud cost per shop) | Medium | Medium | On-device recognition where feasible; measure cost per bill in pilot |

---

## 12. Pilot Plan

### 12.1 Design
- **Size:** 50–100 shops, across one city or district per launch language (e.g., one Tamil-speaking and one Hindi-speaking cluster).
- **Mix:** mostly kiranas, with a smaller set of hardware, stationery and general stores to test catalogue variety.
- **Control:** matched control shops nearby (similar size, footfall, category), with consented weekly data collection (sales takings, stockouts, closures).
- **Duration:** at least one full festival season. Start ~6–8 weeks before the target festival so the habit forms before the spike, and continue ~4 weeks after.

### 12.2 Phases

| Phase | Duration | Goal | Exit criteria |
|---|---|---|---|
| 0. Audio and catalogue groundwork | 4–6 weeks | Collect counter audio, build starter catalogues and lexicons | Benchmark line-item error ≤5% on held-out real counter audio |
| 1. Alpha | 2–4 weeks, 5–10 shops | Billing, receipts, inventory only | Owners billing ≥50% of sales at peak without help |
| 2. Pilot: Owner Mode | 6–8 weeks, 50–100 shops | Habit, briefing, reorder | §10 habit-gate targets trending to plan |
| 3. Pilot: Customer Mode + festival | Through festival + 4 weeks | Advance orders, stock checks, festival stockouts | Measurable stockout and sales differences vs. control |
| 4. Readout | 2 weeks | Decide scale / iterate / stop | Go / no-go review |

### 12.3 Decision rule
- **Go:** habit gate met (≥60% of sales billed, ≥50% day-90 retention) **and** at least one of stockouts or sales clearly better than control.
- **Iterate:** habit gate missed but the cause is identified and fixable (e.g., specific accuracy failures, mic issues).
- **Stop or pivot:** owners abandon voice billing despite accuracy meeting target, which would mean the core bet is wrong.

### 12.4 Pilot operations
- Field agent per ~15–20 shops: onboarding, weekly check-in, issue capture.
- In-app "report a problem" by voice.
- Weekly metrics review; fortnightly lexicon and model updates.

---

## 13. Release Scope

### MVP (Alpha → Pilot Phase 2)
- Voice billing with multi-bill, corrections, unknown items, quick-sale fallback
- Thermal receipt, WhatsApp receipt, UPI QR, cash
- Inventory from sales, manual goods received
- Morning briefing (stock, sales, pending orders)
- Voice reorder to distributors via WhatsApp
- Advance order inbox with Order IDs
- Customer Mode: shop discovery, voice / text stock and price queries, substitutions, takeaway orders
- Tamil + Hindi (code-mixed with English brands)
- Starter catalogues, bulk voice rates, assisted onboarding

### v1 (Pilot Phase 3, before festival)
- Festival forecasting with regional priors and history
- Credit (*udhaar*) ledger
- Spot checks, adjustments, inventory confidence bands
- Invoice and shelf photo capture
- Helper role, returns, discounts
- WhatsApp voice-note order intake
- GST invoice fields

### v2 (post-pilot)
- More languages (Bengali, Telugu, Kannada, Marathi, Malayalam, Gujarati)
- Connected distributor portals and supplier apps
- Batch / expiry tracking
- Data export for accountants and lenders
- Possible open-network listing (e.g., ONDC) for wider discoverability
- iOS owner app

---

## 14. Open Questions

1. **Business model.** Owner subscription, distributor-side fees (better order data), payment-flow economics, or a mix? What will a kirana owner pay, if anything, once the habit forms?
2. **On-device vs. cloud speech recognition.** Which mix meets latency, accuracy, offline and cost targets on ₹8–12k phones?
3. **Hardware.** Do we bundle an earpiece / clip mic and printer, partner with a printer vendor, or rely on what owners already have?
4. **Customer Mode distribution.** Separate app, the same app with a mode switch, or primarily a web link plus WhatsApp?
5. **Availability honesty.** What inventory confidence threshold is needed before showing "In stock" to customers?
6. **Credit (*udhaar*) data.** How do we protect customer credit data within the shop while still allowing reminders?
7. **Distributor incentives.** What makes distributors adopt a connected channel beyond WhatsApp?
8. **Medical and other regulated stores.** What's the minimal compliant scope for pharmacies in a later version?
9. **Shared devices.** Multiple people billing on one phone vs. multiple phones syncing the same shop in real time.
10. **Data for credit.** Sales history could help owners get working-capital loans. Is that a goal, and with what consent model?

---

## 15. Appendix

### 15.1 Glossary

| Term | Meaning |
|---|---|
| Kirana | Neighbourhood grocery / general store in India |
| Annachi kadai | Tamil: "elder brother's shop", the local store run by a familiar owner |
| Lakh / crore | 1 lakh = 100,000; 1 crore = 10 million |
| Udhaar / khata | Store credit / the notebook ledger it's kept in |
| Paav | Quarter (e.g., paav kilo = 250 g) |
| Dedh | One and a half |
| MRP | Maximum Retail Price printed on packaged goods |
| UPI | Unified Payments Interface, India's real-time payment system |
| Quick commerce | 10–30 minute delivery apps for groceries and essentials |

### 15.2 Reach arithmetic (from brief)
- Non-digitized kiranas: ~11.6 million
- 1% of them: ~1.16 lakh shops (≈1.2 lakh)
- × ~200 regular households per shop ≈ **2.3 crore households**
- Plus local hardware, medical, stationery and general stores (not counted)
- Plus distributors serving these shops

### 15.3 Example code-mixed utterances to support at launch

| Utterance | Interpretation |
|---|---|
| "Fortune wala tel ek litre" | Fortune refined oil, 1 L pouch |
| "chhota Surf" | Surf Excel, smallest pack the shop stocks |
| "laal Parle chaar" | Parle-G (red-label variant per shop alias) × 4 |
| "rendu kilo arisi" (Tamil) | Rice, 2 kg (shop's default rice variety) |
| "aadha kilo cheeni" | Sugar, 500 g |
| "₹20 ka dhaniya" | Coriander, ₹20 worth (loose) |
| "neela Rin do" | Rin detergent bar (blue) × 2 |

*Item interpretations depend on each shop's catalogue and learned aliases.*
