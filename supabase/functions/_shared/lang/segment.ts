// Utterance segmentation (task 1C): bill commands + item chunks, in spoken order.
//
// Rules:
//  - Pieces are split on , ; ? ! newline and sentence-final ".".
//  - Inside a piece, "and / aur / um / matrum" separate item chunks.
//  - A number word starts a new item when the current chunk already names a product and the number
//    (plus an optional unit) is followed by another product word: "teen Maggi ek Amul doodh".
//    "Fortune oil one litre" stays one chunk. Weak spot: "laal Parle chaar Surf" with no separator
//    is read as [laal Parle] [chaar Surf].
//  - Commands are matched on word boundaries. A lone "bill" with no number is command-only noise and
//    dropped. Every other word lands in some item chunk; chunks with no content at all (only fillers
//    such as "please") are dropped.
//
// Round 3 (hands-free loop, stock, briefing):
//  - order_pickup: "4821 pickup", "pickup 4821", "bill 4821", "order 4821 kudunga", "order 4821 de do".
//  - order_ready also takes "redy" / "rdy", "4821 is / hai / aachu ready", "ready pannu", "ready karo".
//  - mark_paid and briefing are whole-phrase commands: the rest of the piece must be nothing but the
//    phrase ("cash", "UPI vandhachu", "paid", "kadan" / "briefing", "inniku enna", "stop", "chup"), so
//    a product that merely contains such a word is never swallowed.
//  - Item roles: a piece with a stock question ("Surf evlo irukku?", "Surf kitna bacha?", "how many
//    Surf") yields items with role 'stock_query'; a piece with an arrival ("maal aaya", "10 Surf aaya",
//    "stock vandhachu 5 Fortune") yields items with role 'receive_stock', and the role sticks to the
//    following pieces ("maal aaya, pathu Surf, anju Fortune") until a bill / order command.
//
// Round 4 (owner mode only; `segmentUtterance(text, { owner: false })` keeps customers unchanged):
//  - navigate / query_expiring are whole-phrase commands ("stock kaattu", "enna expire aagudhu").
//  - set_price: a piece with a price word and a number ("Surf rate 62"), or only a number with a
//    currency word ("onnu 50 rs" = the last item); item segment with role 'set_price' + price_paise.
//  - add_product: "pudhu item / naya item ..." opens a new-product run that collects the following
//    pieces ("Tiger biscuit, anju rubai, irupadhu packet") into ONE segment with `new_product`.
//  - expiry: "expiry naalaikku", "best before March" attaches a date to the receipt / new product of
//    the same piece, else to the previous one.
//  - deictic: a receipt or new product named only by "idha" / "ye" / "this" is flagged for the camera.
import type { Command, ItemRole, NewProductDraft, Segment } from '../contracts/lang.ts';
import type { BillNo, PaymentMode } from '../contracts/types.ts';
import { isFillerWord, isSizeWord, isUnitWord, parseChunk } from './normalise.ts';
import { isAmbiguousNumberWord, parseNumber, parseNumberToken } from './numbers.ts';
import { parseTotalPiece } from './total-phrases.ts';
import { CREDIT_WORDS, isCreditPhrase } from './credit-phrases.ts';
import { indiaToday, parseSpokenDate } from './dates.ts';
import { hasRemoveWord, isOnlyRemoveWords, isRefusal, parseRemovePiece } from './remove-phrases.ts';
import {
  findExpiryMarker,
  isDeicticWord,
  matchNavigate,
  matchQueryExpiring,
  parseNewProduct,
  parsePricePiece,
  RECEIVE_EXTRA_DROP,
  startsNewProduct,
} from './owner-phrases.ts';

const SEPARATORS = new Set(['and', 'aur', 'um', 'matrum', 'mattrum', '&']);
const BILL_WORDS = new Set(['bill', 'bil', 'bills', 'beel']);
const NUMBER_PREFIX = new Set(['number', 'no', 'num', 'nambar', 'numbar']);
const READY_WORDS = new Set(['ready', 'redi', 'redy', 'rdy', 'reddy', 'tayar', 'thayar', 'tayyar']);
const READY_TAIL = new Set([
  'ah', 'aachu', 'aayiduchu', 'aayiduchi', 'aagiduchu', 'hai', 'ho', 'gaya', 'gayi', 'hogaya', 'please', 'pls', 'ji',
  // "ready pannu", "ready karo", "ready kar do"
  'pannu', 'pannunga', 'pannungo', 'panniyachu', 'pannitten', 'karo', 'kardo',
]);
/** Allowed between the code and the ready word: "4821 is ready", "4821 hai tayar". */
const READY_LINK = new Set(['is', 'hai', 'aachu', 'ho', 'now']);
const PICKUP_WORDS = new Set(['pickup', 'pikup', 'picup', 'pickupu', 'collect']);
/** "order 4821 kudunga / kodunga / de do / dijiye": give the order, i.e. pickup. Only after "order". */
const GIVE_WORDS = new Set(['kudunga', 'kodunga', 'kudungo', 'kudu', 'kodu', 'dedo', 'dijiye', 'dijie', 'dena', 'de', 'venum', 'edunga']);
const PICKUP_TAIL = new Set(['podu', 'podunga', 'pannu', 'pannunga', 'karo', 'kardo', 'please', 'pls', 'ji']);

// ---- mark_paid ("cash", "UPI vandhachu", "paid", "kadan") ------------------------------------
const PAY_MODE: Readonly<Record<string, PaymentMode>> = {
  upi: 'upi', gpay: 'upi', googlepay: 'upi', phonepe: 'upi', paytm: 'upi', bhim: 'upi',
  cash: 'cash', kash: 'cash', rokda: 'cash', nakad: 'cash', naqad: 'cash',
  ...(Object.fromEntries(CREDIT_WORDS.map((w) => [w, 'credit'])) as Record<string, PaymentMode>),
};
const PAY_MODE_TWO: Readonly<Record<string, PaymentMode>> = { 'g pay': 'upi', 'google pay': 'upi', 'phone pe': 'upi' };
/** No mode named: "paid" works alone, the money words need a verb ("panam vandhachu", "payment done"). */
const PAY_GENERIC_ALONE = new Set(['paid']);
const PAY_GENERIC = new Set(['paid', 'payment', 'paisa', 'paise', 'panam', 'kaasu', 'amount']);
const PAY_TAIL = new Set([
  'vandhachu', 'vandhuchu', 'vandhuduchu', 'vandhirichu', 'vanthachu', 'vanthuchu', 'vandachu', 'aachu', 'aayiduchu',
  'aa', 'gaya', 'gayi', 'aaya', 'aayi', 'aagaya', 'mila', 'mil', 'milgaya', 'ho', 'hogaya', 'done', 'paid', 'payment', 'received',
  'la', 'le', 'mein', 'me', 'se', 'hai', 'kiya', 'diya', 'pay', 'pannitaanga', 'pannittaanga', 'kuduthaanga', 'kuduthachu',
  'men', 'daalo', 'dalo', 'daal', 'rakho', 'rakh', 'vai', 'vei', 'ezhudhunga', 'ezhudhiko', 'podunga', 'pottudu', 'pottudunga',
  'likho', 'likh', 'do', 'ezhudhu', 'ezhuthu', 'podu', 'pannu', 'panniyachu', 'by', 'in', 'on', 'karo', 'kardo',
]);
const POLITE = new Set(['ok', 'okay', 'seri', 'sari', 'haan', 'sir', 'anna', 'ji', 'please', 'pls']);

// ---- briefing ("briefing", "inniku enna", "aaj ka hisaab" / "stop", "chup") ------------------
const BRIEFING_PLAY = new Set([
  'briefing', 'brief', 'morning briefing', 'todays briefing', 'today briefing', 'briefing sollu', 'briefing sollunga', 'briefing batao',
  'briefing play', 'briefing start', 'briefing podu', 'play briefing', 'start briefing',
  'inniku enna', 'innaiku enna', 'innikku enna', 'inniki enna', 'indru enna', 'inru enna', 'inniku enna irukku', 'innaiku enna irukku',
  'inniku enna nilavaram', 'inniku nilavaram', 'inniku kanakku', 'kanakku sollu',
  'aaj ka hisaab', 'aaj ka hisab', 'aaj ka haal', 'aaj kya hai', 'hisaab batao', 'hisab batao', 'hisaab sunao', 'aur batao',
  'summary', 'daily summary', 'today summary', 'todays summary',
]);
const BRIEFING_STOP = new Set([
  'stop', 'chup', 'chup karo', 'chup raho', 'chup ho jao', 'niruthu', 'niruthunga', 'niruttu', 'quiet',
  'stop briefing', 'briefing stop', 'briefing niruthu', 'briefing band karo',
]);

// ---- stock question / stock receipt markers --------------------------------------------------
const QUERY_Q = new Set(['evlo', 'evalo', 'evvalavu', 'evlavu', 'yevlo', 'ethana', 'ethanai', 'etthana', 'kitna', 'kitne', 'kitni']);
const QUERY_LEFT = new Set([
  'irukku', 'iruku', 'irukkudhu', 'irukkuthu', 'irukudhu', 'irukkum', 'bacha', 'bache', 'bachi', 'bachaa', 'baaki', 'baki',
  'stock', 'left', 'remaining', 'balance', 'micham', 'meedhi', 'pada',
  // reliability fix 4: "Surf kitna hai" (only with a question word: kitna / evlo / ...)
  'hai', 'hain',
]);
const QUERY_DROP = new Set([
  ...QUERY_Q, ...QUERY_LEFT, 'how', 'many', 'much', 'is', 'are', 'there', 'do', 'we', 'have', 'of', 'the', 'in', 'hai', 'hain',
  'sollu', 'sollunga', 'batao', 'bata', 'check', 'pannu', 'enna', 'kya',
]);
const ARRIVAL = new Set([
  'aaya', 'aayi', 'aaye', 'aagaya', 'agaya', 'vandhachu', 'vandhuchu', 'vandhuduchu', 'vandhirukku', 'vandhiruku', 'vanthachu',
  'vanthuchu', 'vandachu', 'vandhurchu', 'vandhirichu', 'received', 'arrived',
  // round 4: "pathu Aavin paal vandhuruku"
  'vandhuruku', 'vandhurukku', 'vandhurku', 'vanthuruku', 'vanthirukku',
  // reliability fix 4: "ten came", "vandhuchu", "aa gaya" (above), "came in"
  'came', 'vanthurukku', 'vandhirukkudhu',
]);
const ARRIVAL_SECOND = new Set(['gaya', 'gayi', 'gaye', 'chuka']); // "aa gaya"
const RECEIVE_NOUN = new Set(['maal', 'stock', 'saaman', 'saman', 'samaan', 'sarakku', 'load', 'delivery', 'supply']);
const RECEIVE_VERB = new Set(['add', 'receive', 'received']); // "stock add 10 Surf"
const RECEIVE_DROP = new Set([
  ...ARRIVAL, ...ARRIVAL_SECOND, ...RECEIVE_NOUN, ...RECEIVE_VERB, 'aa', 'hai', 'irukku', 'new', 'pudhu', 'naya', ...RECEIVE_EXTRA_DROP,
]);
const CLOSE_SINGLE = new Set(['close', 'closed', 'clos', 'mudinjathu', 'mudinjadhu', 'mudinchu', 'mudinjidhu', 'mudinchathu']);
const CANCEL_SINGLE = new Set(['cancel', 'cancelled', 'canceled', 'raddu', 'radhu', 'ratthu', 'raddhu']);
// "do it" verb endings after a command: "Bill close panniru", "close pannidu", "band kar do".
// They must never be read as an item ("panniru" was matched to Paneer in a live test).
/** Words that end a stock receipt as a command ("update pannikko", "note pannikko", "stock update",
 *  "kar do", "add pannikko"): a piece made only of these is dropped after a receipt. */
const RECEIPT_TAIL = new Set([
  'update', 'updated', 'note', 'stock', 'add', 'kar', 'karo', 'kardo', 'do', 'pannikko', 'panniko', 'pannikonga', 'pannikkonga', 'pannu', 'pannunga',
  'pannidu', 'please', 'pls', 'seri', 'sari', 'ok', 'okay', 'save', 'entry', 'podu', 'podunga', 'likh', 'likho', 'lo', 'le', 'ezhudhu',
]);
const COMMAND_TAIL = new Set(['pannu', 'pannunga', 'pannungo', 'panniru', 'pannirunga', 'pannidu', 'pannidunga', 'pannidungo', 'pannikko', 'pannikka', 'pannikkavo', 'pannikonga', 'panniko', 'pannirukken', 'panniten', 'pannitten', 'panniyachu', 'pannirlam', 'pannalam', 'seyyu', 'seiyu', 'karo', 'kardo', 'kar', 'karna', 'kariye', 'kijiye', 'kijie', 'kardijiye', 'do', 'please', 'pls']);

// ---- scan sheet filler (scan webcam test: "Indha barcode-ukku" became an unknown item) ---------
/** "indha barcode-ukku", "to this barcode", "is barcode ko", "barcode": the item the camera sees. */
const SCAN_BARCODE_RE =
  /(?:\b(?:to|for|on|in|into)\s+)?(?:\b(?:indha|intha|inda|idhu|ithu|idha|itha|this|the|is|iss|isi|ye|yeh|that)\s+)?\bbar[\s-]?codes?(?:[\s-]*(?:ukkaga|ukku|kku|ku|ko|ke|pe|par|mein|me|la|le|kaga))?\b/gi;
/** Pointing words of the scan sheet ("add those to X", "these", "indha item", "ye wala"), on top of
 *  isDeicticWord. Reliability fix 3: "item" and the Tamil / Hindi pointing and "put it" words too. */
const SCAN_POINTING = new Set([
  'those', 'them', 'that', 'item', 'items', 'ivan', 'iva', 'ivai', 'ithai', 'idhai', 'isse', 'iske', 'wala', 'wali', 'vala', 'waala',
  'irukkiradha', 'irukkiradhu', 'irukradha', 'irukradhu', 'irukuradhu', 'irukkuradhu', 'irukkira', 'podu', 'podunga', 'daalo', 'dalo',
]);
/** "this one" / "that one": pointing, the "one" is not a quantity (scan sheet only). */
const SCAN_THIS_ONE_RE = /\b(this|that|idhu|idha)\s+one\b/gi;
/** "bill-la", "bill la", "bill mein" with no number: "on the bill", never a product (scan sheet only). */
const SCAN_ON_BILL_RE = /\b(?:bill|bil)[\s-]?(?:la|le|lae|il|ile|mein|me|pe|ku|kku|ukku)\b/gi;
/** Words that never name an item in the scan sheet: "new stock", "more", "add … to", "stock add". */
const SCAN_DROP = new Set(['more', 'extra', 'to', 'too', 'for', 'into', 'came', 'come', 'in', 'link', 'linked', 'linking', 'connect', 'attach', 'same', 'as', 'screen', 'with']);
/** Scan sheet small talk (phone test: "Can you scan this barcode?" offered Chana Dal for "can"; "No,
 *  it's named …"): conversational words that never name an item there. Scan mode only. */
const SCAN_CHAT = new Set(['can', 'could', 'you', 'scan', 'scanning', 'please', 'pls', 'plz', "it's", 'its', 'named', 'called', 'no', 'ok', 'okay', 'hello', 'hey', 'just']);

/** Scan sheet: is this piece really a stock question ("Surf evlo irukku", "how many Surf")? A bare
 *  "stock" is not ("Milk Bikis new stock" is a receipt). */
function isScanStockQuery(cl: string[]): boolean {
  const has = (set: ReadonlySet<string>): boolean => cl.some((w) => set.has(w));
  if (has(QUERY_Q) && has(QUERY_LEFT)) return true;
  return cl.includes('how') && (cl.includes('many') || (cl.includes('much') && has(QUERY_LEFT)));
}

const clean = (w: string): string => w.toLowerCase().replace(/^[^a-z0-9ऀ-෿]+|[^a-z0-9ऀ-෿]+$/g, '');

function splitPieces(text: string): string[] {
  const t = text.replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  return t.split(/[,;?!\n|]+|\.(?=\s|$)/).map((p) => p.trim()).filter(Boolean);
}

/** Length of a close phrase starting at i (0 if none). Includes optional politeness tail. */
function matchClose(cl: string[], i: number): number {
  const w = cl[i];
  if (w === undefined) return 0;
  let len = 0;
  if (CLOSE_SINGLE.has(w)) len = 1;
  else if ((w === 'band' || w === 'bandh') && cl[i + 1] === 'karo') len = 2;
  else if ((w === 'band' || w === 'bandh') && cl[i + 1] === 'kar' && cl[i + 2] === 'do') len = 3;
  else if ((w === 'band' || w === 'bandh') && cl[i + 1] === 'kardo') len = 2;
  if (len === 0) return 0;
  while (COMMAND_TAIL.has(cl[i + len] ?? '')) len++;
  return len;
}

function matchCancel(cl: string[], i: number): number {
  const w = cl[i];
  if (w === undefined || !CANCEL_SINGLE.has(w)) return 0;
  let len = 1;
  while (COMMAND_TAIL.has(cl[i + len] ?? '')) len++;
  return len;
}

function billNumber(w: string | undefined, next: string | undefined): BillNo | null {
  if (w === undefined) return null;
  const n = parseNumber(w, true);
  if (n === null || !Number.isInteger(n) || n < 1 || n > 5) return null;
  // "bill 2 kilo sugar": the number is a quantity, not a bill number.
  if (isUnitWord(next)) return null;
  return n as BillNo;
}

interface Matched {
  len: number;
  command: Command | null;
}

const isCode = (w: string | undefined): w is string => w !== undefined && /^\d{4}$/.test(w);

/** Skips "order [number]" and returns the index where the code should be. */
function afterOrderPrefix(cl: string[], i: number): number {
  let j = i;
  if (cl[j] === 'order') {
    j++;
    if (NUMBER_PREFIX.has(cl[j] ?? '')) j++;
  }
  return j;
}

/** "[order] [number] 4821 [is] ready" or "ready 4821". */
function tryOrderReady(cl: string[], i: number): Matched | null {
  const j = afterOrderPrefix(cl, i);
  const code = cl[j];
  if (isCode(code)) {
    let k = j + 1;
    if (READY_LINK.has(cl[k] ?? '') && READY_WORDS.has(cl[k + 1] ?? '')) k++;
    if (READY_WORDS.has(cl[k] ?? '')) {
      let len = k + 1 - i;
      while (READY_TAIL.has(cl[i + len] ?? '')) len++;
      return { len, command: { kind: 'order_ready', order_code: code } };
    }
  }
  const nxt = cl[i + 1];
  if (READY_WORDS.has(cl[i] ?? '') && isCode(nxt)) {
    return { len: 2, command: { kind: 'order_ready', order_code: nxt } };
  }
  return null;
}

/** "[order] 4821 pickup", "pickup [order] 4821", "bill 4821", "order 4821 kudunga", "order 4821 de do". */
function tryOrderPickup(cl: string[], i: number): Matched | null {
  const pickupAt = (k: number): number => (PICKUP_WORDS.has(cl[k] ?? '') ? 1 : cl[k] === 'pick' && cl[k + 1] === 'up' ? 2 : 0);
  const giveAt = (k: number): number => (cl[k] === 'de' && cl[k + 1] === 'do' ? 2 : GIVE_WORDS.has(cl[k] ?? '') ? 1 : 0);
  const done = (len: number, code: string): Matched => {
    let n = len;
    while (PICKUP_TAIL.has(cl[i + n] ?? '')) n++;
    return { len: n, command: { kind: 'order_pickup', order_code: code } };
  };

  // "bill 4821": bill numbers are 1..5, so four digits after "bill" can only be an order code.
  if (BILL_WORDS.has(cl[i] ?? '')) {
    let j = i + 1;
    while (NUMBER_PREFIX.has(cl[j] ?? '')) j++;
    const code = cl[j];
    return isCode(code) ? done(j + 1 - i, code) : null;
  }

  const j = afterOrderPrefix(cl, i);
  const code = cl[j];
  if (isCode(code)) {
    const hadOrder = j > i;
    // "4821 pickup", "order 4821 kudunga" (give-words only after "order"), "4821 bill [podu]".
    const p = pickupAt(j + 1) || (hadOrder ? giveAt(j + 1) : 0) || (BILL_WORDS.has(cl[j + 1] ?? '') ? 1 : 0);
    if (p > 0) return done(j + 1 + p - i, code);
  }
  const p = pickupAt(i);
  if (p > 0) {
    const k = afterOrderPrefix(cl, i + p);
    const c = cl[k];
    if (isCode(c)) return done(k + 1 - i, c);
  }
  return null;
}

/** Letters and digits only, politeness dropped: the words a whole-phrase command is matched on. */
function phraseWords(cl: string[], i: number): string[] {
  return cl
    .slice(i)
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter((w) => w && !POLITE.has(w));
}

/** mark_paid, only when the REST of the piece is nothing but a payment phrase. */
function tryPay(cl: string[], i: number): Matched | null {
  // "khata-la podu": the case ending is a word of its own here.
  let t = cl.slice(i).flatMap((w) => w.split(/[^a-z0-9]+/)).filter((w) => w && !POLITE.has(w));
  if (t.length === 0) return null;
  const credit = isCreditPhrase(t);
  if (credit !== null) return credit ? { len: cl.length - i, command: { kind: 'mark_paid', mode: 'credit', inferred: false } } : null;
  if (t[0] === 'u' && t[1] === 'p' && t[2] === 'i') t = ['upi', ...t.slice(3)]; // "U P I"
  let mode: PaymentMode | null = null;
  let k = 0;
  const two = PAY_MODE_TWO[`${t[0]} ${t[1] ?? ''}`];
  const one = PAY_MODE[t[0] as string];
  if (two) [mode, k] = [two, 2];
  else if (one) [mode, k] = [one, 1];
  else if (PAY_GENERIC.has(t[0] as string)) k = 1;
  else return null;
  const tail = t.slice(k);
  for (const w of tail) {
    if (PAY_MODE[w]) mode ??= PAY_MODE[w] as PaymentMode; // "paid by cash"
    else if (!PAY_TAIL.has(w)) return null;
  }
  // "payment" / "panam" alone say nothing; "paid" alone does.
  if (mode === null && tail.length === 0 && !PAY_GENERIC_ALONE.has(t[0] as string)) return null;
  return { len: cl.length - i, command: { kind: 'mark_paid', mode: mode ?? 'upi', inferred: mode === null } };
}

/** briefing play / stop, only when the REST of the piece is exactly one of the known phrases. */
function tryBriefing(cl: string[], i: number): Matched | null {
  const phrase = phraseWords(cl, i).join(' ');
  if (BRIEFING_PLAY.has(phrase)) return { len: cl.length - i, command: { kind: 'briefing', action: 'play' } };
  if (BRIEFING_STOP.has(phrase)) return { len: cl.length - i, command: { kind: 'briefing', action: 'stop' } };
  return null;
}

/** Does this piece announce that goods arrived? "maal aaya", "10 Surf aaya", "stock vandhachu 5 Fortune", "stock add". */
/** "new stock", "pudhu stock", "naya maal", "fresh stock": goods arrived (a stock question is not). */
const NEW_STOCK_ADJ = new Set(['new', 'pudhu', 'puthu', 'pudhiya', 'naya', 'nayi', 'naye', 'fresh']);
function isNewStockPiece(cl: string[]): boolean {
  if (!cl.some((w, k) => NEW_STOCK_ADJ.has(w) && (cl[k + 1] === 'stock' || cl[k + 1] === 'maal' || cl[k + 1] === 'stocks'))) return false;
  const has = (set: ReadonlySet<string>): boolean => cl.some((w) => set.has(w));
  // "new stock evlo irukku", "how many new stock": still a question.
  return !(has(QUERY_Q) && has(QUERY_LEFT)) && !(cl.includes('how') && (cl.includes('many') || cl.includes('much')));
}

function isReceivePiece(cl: string[]): boolean {
  if (isNewStockPiece(cl)) return true;
  const arrival = cl.some(
    (w, k) =>
      ARRIVAL.has(w) ||
      (w === 'aa' && ARRIVAL_SECOND.has(cl[k + 1] ?? '')) ||
      // "pathu vandhu iruku" (round 4)
      ((w === 'vandhu' || w === 'vanthu') && (cl[k + 1] === 'iruku' || cl[k + 1] === 'irukku')),
  );
  if (arrival) return true;
  return cl.some((w) => RECEIVE_NOUN.has(w)) && cl.some((w) => RECEIVE_VERB.has(w));
}

/** Does this piece ask how much is left? "Surf evlo irukku", "Surf kitna bacha", "how many Surf", "Surf stock". */
function isStockQueryPiece(cl: string[]): boolean {
  const has = (set: ReadonlySet<string>): boolean => cl.some((w) => set.has(w));
  if (has(QUERY_Q) && has(QUERY_LEFT)) return true;
  if (cl.includes('how') && (cl.includes('many') || (cl.includes('much') && has(QUERY_LEFT)))) return true;
  return cl.includes('stock');
}

function tryBill(cl: string[], i: number): Matched | null {
  if (!BILL_WORDS.has(cl[i] ?? '')) return null;
  let j = i + 1;
  while (NUMBER_PREFIX.has(cl[j] ?? '')) j++;
  const n = billNumber(cl[j], cl[j + 1]);
  const k = n === null ? i + 1 : j + 1;
  const close = matchClose(cl, k);
  if (close > 0) return { len: k - i + close, command: { kind: 'close_bill', bill_no: n } };
  const cancel = matchCancel(cl, k);
  if (cancel > 0) return { len: k - i + cancel, command: { kind: 'cancel_bill', bill_no: n } };
  if (n !== null) return { len: k - i, command: { kind: 'switch_bill', bill_no: n } };
  return { len: 1, command: null }; // lone "bill": noise
}

/** Bare "close" / "cancel", optionally followed by "bill N". */
function tryBareClose(cl: string[], i: number): Matched | null {
  const close = matchClose(cl, i);
  const cancel = close > 0 ? 0 : matchCancel(cl, i);
  const len = close || cancel;
  if (len === 0) return null;
  let total = len;
  let billNo: BillNo | null = null;
  if (BILL_WORDS.has(cl[i + total] ?? '')) {
    let j = i + total + 1;
    while (NUMBER_PREFIX.has(cl[j] ?? '')) j++;
    const n = billNumber(cl[j], cl[j + 1]);
    if (n !== null) {
      billNo = n;
      total = j + 1 - i;
    }
  }
  return { len: total, command: close > 0 ? { kind: 'close_bill', bill_no: billNo } : { kind: 'cancel_bill', bill_no: billNo } };
}

const isNumberLike = (w: string): boolean => parseNumberToken(w) !== null;

function isProductWord(cl: string[], j: number): boolean {
  const w = cl[j] as string;
  if (isNumberLike(w) || isAmbiguousNumberWord(w)) return false;
  const prev = cl[j - 1];
  if (isUnitWord(w, prev !== undefined && isNumberLike(prev))) return false;
  return !isSizeWord(w) && !isFillerWord(w);
}

/** Does a new item start at number word cl[j]? */
function startsNewItem(cl: string[], j: number): boolean {
  const w = cl[j] as string;
  const prev = cl[j - 1];
  let k = j + 1;
  if (isAmbiguousNumberWord(w)) {
    if (!isUnitWord(cl[k])) return false;
  } else if (!isNumberLike(w)) return false;
  if (prev !== undefined && isNumberLike(prev)) return false;
  if (isUnitWord(cl[k], true)) {
    // "Surf 500 g Maggi": a pack size trailing the product, not a new quantity.
    const v = parseNumberToken(w);
    const u = cl[k];
    if (v !== null && v >= 50 && (u === 'g' || u === 'gm' || u === 'gram' || u === 'grams' || u === 'ml')) return false;
    k++;
  }
  for (; k < cl.length; k++) {
    const x = cl[k] as string;
    if (isNumberLike(x)) return false;
    if (isProductWord(cl, k)) return true;
  }
  return false;
}

function splitItems(words: string[]): string[][] {
  const cl = words.map(clean);
  const chunks: string[][] = [];
  let cur: string[] = [];
  let hasProduct = false;
  for (let j = 0; j < words.length; j++) {
    if (j > 0 && hasProduct && startsNewItem(cl, j)) {
      chunks.push(cur);
      cur = [];
      hasProduct = false;
    }
    cur.push(words[j] as string);
    if (isProductWord(cl, j)) hasProduct = true;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

function emitItems(buf: string[], out: Segment[], role: ItemRole | null, owner = true): void {
  if (buf.length === 0) return;
  for (const words of splitItems(buf)) {
    const raw = words.join(' ');
    const chunk = parseChunk(raw);
    const hasContent = chunk.normalised.length > 0;
    if (!hasContent) continue;
    const named = chunk.product_phrase.split(' ').filter(Boolean);
    // A bill item named only by "idhu" / "this" ("idhu pathu bill 1 add pannikko" at the counter) is
    // flagged too: there is nothing to match, the owner is asked which item (validate.ts).
    const deictic =
      named.length > 0 &&
      ((role === 'receive_stock' && named.every(isDeicticWord)) || (role === null && owner && named.every((w) => isDeicticWord(w) && w !== 'it')));
    if (deictic) out.push({ type: 'item', raw, chunk: { ...chunk, product_phrase: '' }, ...(role ? { role } : {}), deictic: true });
    else out.push(role ? { type: 'item', raw, chunk, role } : { type: 'item', raw, chunk });
  }
}

const DEICTIC_ADD = new Set(['add', 'sethuko', 'serthuko', 'sethu', 'serthu', 'rakh', 'rakho', 'daal', 'daalo', 'receive']);

/**
 * Round 4 camera path: "idha add panniko, pathu vandhu iruku" = one receipt of THIS, quantity 10.
 * A receipt with a number but no product words joins a neighbouring "idha" receipt, or becomes one.
 */
function mergeDeictic(out: Segment[]): Segment[] {
  const res: Segment[] = [];
  for (const s of out) {
    if (s.type !== 'item' || s.role !== 'receive_stock' || s.chunk.product_phrase !== '') {
      res.push(s);
      continue;
    }
    const prev = res[res.length - 1];
    if (prev && prev.type === 'item' && prev.role === 'receive_stock' && prev.deictic) {
      if (s.chunk.quantity.explicit && !prev.chunk.quantity.explicit) prev.chunk = { ...prev.chunk, quantity: s.chunk.quantity };
      prev.raw = `${prev.raw}, ${s.raw}`;
      if (s.expiry) prev.expiry = s.expiry;
      continue;
    }
    res.push(s.chunk.quantity.explicit ? { ...s, deictic: true } : s);
  }
  // "pathu vandhu iruku, idha": the number came first.
  for (let k = res.length - 1; k > 0; k--) {
    const a = res[k - 1] as Segment;
    const b = res[k] as Segment;
    if (a.type === 'item' && b.type === 'item' && a.role === 'receive_stock' && b.role === 'receive_stock' && a.deictic && b.deictic && a.chunk.product_phrase === '' && b.chunk.product_phrase === '') {
      const qty = a.chunk.quantity.explicit ? a.chunk.quantity : b.chunk.quantity;
      res.splice(k - 1, 2, { ...b, raw: `${a.raw}, ${b.raw}`, chunk: { ...b.chunk, quantity: qty }, expiry: b.expiry ?? a.expiry });
    }
  }
  return res;
}

export interface SegmentOptions {
  /** Round 4 owner phrases (navigate, expiring, set_price, add_product, expiry). Default true. */
  owner?: boolean;
  /** 'YYYY-MM-DD' used for spoken expiry dates. Default: today in India. */
  today?: string;
  /** Scan-fix: the "Scan item" sheet is open. Every item piece is a stock receipt (as if "maal aaya"
   *  had been said first) and no command ends that. Owner only. */
  scan?: boolean;
}

/** Speech-to-text puts stops where it likes: "Last item. Cancel.", "Bill 2, cancel", "rendu Maggi,
 *  venaam". A piece that is only a remove word belongs to the piece before it. */
function joinRemoveWords(pieces: string[]): string[] {
  const out: string[] = [];
  for (const p of pieces) {
    const prev = out[out.length - 1];
    const words = (t: string): string[] => t.split(/\s+/).map(clean).filter(Boolean);
    if (prev !== undefined && isOnlyRemoveWords(words(p)) && !hasRemoveWord(words(prev))) out[out.length - 1] = `${prev} ${p}`;
    // "no, Surf hatao": the "no" before it names nothing.
    else if (prev !== undefined && hasRemoveWord(words(p)) && isRefusal(words(prev))) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

const isCommandWord = (cl: string[], i: number): boolean =>
  !!(tryOrderReady(cl, i) ?? tryOrderPickup(cl, i) ?? (BILL_WORDS.has(cl[i] ?? '') ? tryBill(cl, i) : null) ?? tryBareClose(cl, i));

/** Attach an expiry to the receipt / new product it belongs to: the latest one at or after `from`, else the latest overall. */
function attachExpiry(out: Segment[], from: number, expiry: string | null): void {
  if (!expiry) return;
  const takes = (s: Segment): boolean => s.type === 'item' && (s.role === 'receive_stock' || s.role === 'add_product');
  let target = -1;
  for (let k = out.length - 1; k >= 0; k--) {
    const s = out[k] as Segment;
    if (s.type === 'command' && k < from) break;
    if (takes(s)) {
      target = k;
      break;
    }
  }
  if (target >= 0) (out[target] as Extract<Segment, { type: 'item' }>).expiry = expiry;
}

/** Commands after which later pieces are ordinary bill items again. */
const ENDS_RECEIVING: ReadonlySet<Command['kind']> = new Set(['switch_bill', 'close_bill', 'cancel_bill', 'order_ready', 'order_pickup', 'mark_paid']);

/** Split a transcript into commands and item chunks, in spoken order. */
export function segmentUtterance(text: string, opts: SegmentOptions = {}): Segment[] {
  const out: Segment[] = [];
  const owner = opts.owner !== false;
  const today = opts.today ?? indiaToday();
  /** "maal aaya, pathu Surf, anju Fortune": the receipt carries over to the following pieces. */
  const scan = owner && opts.scan === true;
  let receiving = scan;
  /** An add_product run: its segment (already in `out`) and the words collected so far. */
  let draft: { seg: Extract<Segment, { type: 'item' }>; words: string[] } | null = null;
  const finishDraft = (): void => {
    if (!draft) return;
    const { draft: np, deictic } = parseNewProduct(draft.words);
    const seg = draft.seg;
    seg.raw = draft.words.join(' ');
    seg.chunk = parseChunk(np.name);
    seg.new_product = np as NewProductDraft;
    if (deictic) seg.deictic = true;
    draft = null;
  };
  const pieces = splitPieces(text);
  for (const rawPiece of owner && !scan ? joinRemoveWords(pieces) : pieces) {
    const piece = scan ? rawPiece.replace(SCAN_BARCODE_RE, ' idha ').replace(SCAN_THIS_ONE_RE, ' $1 ').replace(SCAN_ON_BILL_RE, ' ').trim() : rawPiece;
    if (!piece) continue;
    let words = piece.split(/\s+/).filter(Boolean);
    /** Scan sheet: this piece is a receipt, its filler already dropped. */
    let scanReceipt = false;
    let cl = words.map(clean);
    const outStart = out.length;
    let expiry: string | null | undefined;

    if (owner) {
      const pw = phraseWords(cl, 0);
      const screen = matchNavigate(pw);
      if (screen || matchQueryExpiring(pw)) {
        finishDraft();
        receiving = scan;
        out.push({ type: 'command', raw: piece, command: screen ? { kind: 'navigate', screen } : { kind: 'query_expiring' } });
        continue;
      }
      const mark = findExpiryMarker(cl);
      if (mark) {
        expiry = parseSpokenDate(words.slice(mark.at + mark.len).join(' '), today);
        words = words.slice(0, mark.at);
        cl = cl.slice(0, mark.at);
      }
      if (startsNewProduct(cl)) {
        finishDraft();
        receiving = scan;
        const seg: Extract<Segment, { type: 'item' }> = { type: 'item', raw: '', chunk: parseChunk(''), role: 'add_product', ...(expiry ? { expiry } : {}) };
        out.push(seg);
        draft = { seg, words: [...words] };
        continue;
      }
      if (draft) {
        if (!cl.some((_, i) => isCommandWord(cl, i)) && !tryPay(cl, 0) && !tryBriefing(cl, 0)) {
          draft.words.push(...words);
          if (expiry) draft.seg.expiry = expiry;
          continue;
        }
        finishDraft();
      }
      // Reliability fix 4: a piece that is only a command tail after a receipt ("…, update pannikko",
      // "…, note pannikko", "…, stock update", "…, update kar do") is never an item.
      if ((receiving || scan) && cl.length > 0 && cl.every((w) => RECEIPT_TAIL.has(w))) continue;
      // Scan sheet: filler and pointing words go ("Twenty five more new stock add to this barcode" =
      // "twenty five"); a piece left with no product words points at the scanned item ("idha").
      if (scan && cl.length && !isScanStockQuery(cl) && !tryPay(cl, 0) && !tryBriefing(cl, 0)) {
        const pointing = cl.some((w) => isDeicticWord(w) || SCAN_POINTING.has(w));
        const keep = cl.map((w) => !(RECEIVE_DROP.has(w) || SCAN_DROP.has(w) || SCAN_CHAT.has(w) || SCAN_POINTING.has(w) || isDeicticWord(w)));
        words = words.filter((_, k) => keep[k]);
        cl = cl.filter((_, k) => keep[k]);
        scanReceipt = true;
        const named = cl.some((w, k) => isProductWord(cl, k) && !BILL_WORDS.has(w));
        if (pointing && !named && !parsePricePiece(words, cl)) {
          words.push('idha');
          cl.push('idha');
        }
        if (words.length === 0) continue;
      }
      // Live bug: "last item cancel" cancelled the whole bill. Remove words are read here, before any
      // bill command (remove-phrases.ts): the bill, its last line, the named line, or a question.
      const removals = !scan && !isStockQueryPiece(cl) && !isReceivePiece(cl) ? parseRemovePiece(words, cl) : null;
      if (removals) {
        finishDraft();
        const raw = words.join(' ');
        for (const r of removals) {
          if (r.kind === 'cancel_bill') out.push({ type: 'command', raw, command: { kind: 'cancel_bill', bill_no: r.bill_no } });
          else if (r.kind === 'remove_last') out.push({ type: 'command', raw, command: { kind: 'remove_last', bill_no: r.bill_no } });
          else if (r.kind === 'unclear') out.push({ type: 'command', raw, command: { kind: 'remove_unclear' } });
          else out.push({ type: 'item', raw, chunk: parseChunk(r.words.join(' ')), role: 'remove', ...(r.bill_no ? { bill_no: r.bill_no } : {}) });
        }
        continue;
      }
      const total = !scan ? parseTotalPiece(cl) : null;
      if (total) {
        out.push({ type: 'command', raw: words.join(' '), command: { kind: 'bill_total', bill_no: total.bill_no } });
        continue;
      }
      const price = cl.length && !isStockQueryPiece(cl) ? parsePricePiece(words, cl) : null;
      if (price) {
        const raw = words.join(' ');
        const chunk = parseChunk(price.productWords.join(' '));
        out.push({ type: 'item', raw, chunk: price.productWords.length ? chunk : { ...chunk, product_phrase: '' }, role: 'set_price', price_paise: price.price_paise });
        continue;
      }
      if (words.length === 0) {
        if (expiry !== undefined) attachExpiry(out, outStart, expiry);
        continue;
      }
    }

    // Whole-piece phrases first, so "UPI vandhachu" is a payment and never a stock receipt.
    const whole = tryPay(cl, 0) ?? tryBriefing(cl, 0);
    let role: ItemRole | null = null;
    if (!whole) {
      // "idha add panniko": add THIS (the camera names it) is a stock receipt too (round 4, owner).
      // "idhu pathu bill 1 add pannikko" names a bill: an add to that bill, not a stock receipt.
      const namesBill = cl.some((w, k) => BILL_WORDS.has(w) && billNumber(cl[k + 1], cl[k + 2]) !== null);
      const deicticAdd = owner && !namesBill && cl.some(isDeicticWord) && cl.some((w) => DEICTIC_ADD.has(w));
      const drop = scanReceipt ? null : isReceivePiece(cl) || deicticAdd ? RECEIVE_DROP : isStockQueryPiece(cl) ? QUERY_DROP : null;
      if (drop === RECEIVE_DROP) {
        role = 'receive_stock';
        receiving = true;
      } else if (drop === QUERY_DROP) role = 'stock_query';
      else if (receiving) role = 'receive_stock';
      if (drop) {
        const keep = cl.map((w) => !drop.has(w));
        words = words.filter((_, k) => keep[k]);
        cl = cl.filter((_, k) => keep[k]);
      }
    }

    let buf: string[] = [];
    const flush = (): void => {
      emitItems(buf, out, role, owner);
      buf = [];
    };
    let i = 0;
    while (i < words.length) {
      const c = cl[i] as string;
      // "aur batao" is a whole phrase: try it before "aur" is read as a separator.
      const phrase = buf.length === 0 && SEPARATORS.has(c) ? tryBriefing(cl, i) : null;
      if (!phrase && SEPARATORS.has(c)) {
        flush();
        i++;
        continue;
      }
      const m =
        phrase ??
        tryOrderReady(cl, i) ??
        tryOrderPickup(cl, i) ??
        tryBill(cl, i) ??
        tryBareClose(cl, i) ??
        // "Bill 1 close cash": a payment or briefing phrase may also follow a command in the same piece.
        (buf.length === 0 ? (tryPay(cl, i) ?? tryBriefing(cl, i)) : null);
      if (m) {
        flush();
        // A cancel word that does not name the bill never cancels it (see remove-phrases.ts).
        if (m.command?.kind === 'cancel_bill' && owner && !scan && !cl.some((w) => BILL_WORDS.has(w))) m.command = { kind: 'remove_unclear' };
        if (m.command) {
          finishDraft();
          out.push({ type: 'command', raw: words.slice(i, i + m.len).join(' '), command: m.command });
          if (ENDS_RECEIVING.has(m.command.kind) && !scan) {
            receiving = false;
            if (role === 'receive_stock') role = null;
          }
        }
        i += m.len;
        continue;
      }
      buf.push(words[i] as string);
      i++;
    }
    flush();
    if (expiry !== undefined) attachExpiry(out, outStart, expiry);
  }
  finishDraft();
  return owner ? mergeDeictic(out) : out;
}
