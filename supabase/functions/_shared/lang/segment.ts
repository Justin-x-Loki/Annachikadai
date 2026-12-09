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
import type { Command, ItemRole, Segment } from '../contracts/lang.ts';
import type { BillNo, PaymentMode } from '../contracts/types.ts';
import { isFillerWord, isSizeWord, isUnitWord, parseChunk } from './normalise.ts';
import { isAmbiguousNumberWord, parseNumber, parseNumberToken } from './numbers.ts';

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
  credit: 'credit', kadan: 'credit', kadhan: 'credit', kadanu: 'credit', udhaar: 'credit', udhar: 'credit', udhari: 'credit',
  khata: 'credit', khaata: 'credit',
};
const PAY_MODE_TWO: Readonly<Record<string, PaymentMode>> = { 'g pay': 'upi', 'google pay': 'upi', 'phone pe': 'upi' };
/** No mode named: "paid" works alone, the money words need a verb ("panam vandhachu", "payment done"). */
const PAY_GENERIC_ALONE = new Set(['paid']);
const PAY_GENERIC = new Set(['paid', 'payment', 'paisa', 'paise', 'panam', 'kaasu', 'amount']);
const PAY_TAIL = new Set([
  'vandhachu', 'vandhuchu', 'vandhuduchu', 'vandhirichu', 'vanthachu', 'vanthuchu', 'vandachu', 'aachu', 'aayiduchu',
  'aa', 'gaya', 'gayi', 'aaya', 'aayi', 'aagaya', 'mila', 'mil', 'milgaya', 'ho', 'hogaya', 'done', 'paid', 'payment', 'received',
  'la', 'le', 'mein', 'me', 'se', 'hai', 'kiya', 'diya', 'pay', 'pannitaanga', 'pannittaanga', 'kuduthaanga', 'kuduthachu',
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
]);
const QUERY_DROP = new Set([
  ...QUERY_Q, ...QUERY_LEFT, 'how', 'many', 'much', 'is', 'are', 'there', 'do', 'we', 'have', 'of', 'the', 'in', 'hai', 'hain',
  'sollu', 'sollunga', 'batao', 'bata', 'check', 'pannu', 'enna', 'kya',
]);
const ARRIVAL = new Set([
  'aaya', 'aayi', 'aaye', 'aagaya', 'agaya', 'vandhachu', 'vandhuchu', 'vandhuduchu', 'vandhirukku', 'vandhiruku', 'vanthachu',
  'vanthuchu', 'vandachu', 'vandhurchu', 'vandhirichu', 'received', 'arrived',
]);
const ARRIVAL_SECOND = new Set(['gaya', 'gayi', 'gaye', 'chuka']); // "aa gaya"
const RECEIVE_NOUN = new Set(['maal', 'stock', 'saaman', 'saman', 'samaan', 'sarakku', 'load', 'delivery', 'supply']);
const RECEIVE_VERB = new Set(['add', 'receive', 'received']); // "stock add 10 Surf"
const RECEIVE_DROP = new Set([
  ...ARRIVAL, ...ARRIVAL_SECOND, ...RECEIVE_NOUN, ...RECEIVE_VERB, 'aa', 'hai', 'irukku', 'new', 'pudhu', 'naya',
]);
const CLOSE_SINGLE = new Set(['close', 'closed', 'clos', 'mudinjathu', 'mudinjadhu', 'mudinchu', 'mudinjidhu', 'mudinchathu']);
const CANCEL_SINGLE = new Set(['cancel', 'cancelled', 'canceled', 'raddu', 'radhu', 'ratthu', 'raddhu']);
const COMMAND_TAIL = new Set(['karo', 'kardo', 'pannunga', 'pannu', 'pannungo', 'kijiye', 'please', 'pls']);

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
  let t = phraseWords(cl, i);
  if (t.length === 0) return null;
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
function isReceivePiece(cl: string[]): boolean {
  const arrival = cl.some((w, k) => ARRIVAL.has(w) || (w === 'aa' && ARRIVAL_SECOND.has(cl[k + 1] ?? '')));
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

function emitItems(buf: string[], out: Segment[], role: ItemRole | null): void {
  if (buf.length === 0) return;
  for (const words of splitItems(buf)) {
    const raw = words.join(' ');
    const chunk = parseChunk(raw);
    const hasContent = chunk.normalised.length > 0;
    if (hasContent) out.push(role ? { type: 'item', raw, chunk, role } : { type: 'item', raw, chunk });
  }
}

/** Commands after which later pieces are ordinary bill items again. */
const ENDS_RECEIVING: ReadonlySet<Command['kind']> = new Set(['switch_bill', 'close_bill', 'cancel_bill', 'order_ready', 'order_pickup', 'mark_paid']);

/** Split a transcript into commands and item chunks, in spoken order. */
export function segmentUtterance(text: string): Segment[] {
  const out: Segment[] = [];
  /** "maal aaya, pathu Surf, anju Fortune": the receipt carries over to the following pieces. */
  let receiving = false;
  for (const piece of splitPieces(text)) {
    let words = piece.split(/\s+/).filter(Boolean);
    let cl = words.map(clean);

    // Whole-piece phrases first, so "UPI vandhachu" is a payment and never a stock receipt.
    const whole = tryPay(cl, 0) ?? tryBriefing(cl, 0);
    let role: ItemRole | null = null;
    if (!whole) {
      const drop = isReceivePiece(cl) ? RECEIVE_DROP : isStockQueryPiece(cl) ? QUERY_DROP : null;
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
      emitItems(buf, out, role);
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
        if (m.command) {
          out.push({ type: 'command', raw: words.slice(i, i + m.len).join(' '), command: m.command });
          if (ENDS_RECEIVING.has(m.command.kind)) {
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
  }
  return out;
}
