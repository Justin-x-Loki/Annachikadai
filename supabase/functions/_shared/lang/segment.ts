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
import type { Command, Segment } from '../contracts/lang.ts';
import type { BillNo } from '../contracts/types.ts';
import { isFillerWord, isSizeWord, isUnitWord, parseChunk } from './normalise.ts';
import { isAmbiguousNumberWord, parseNumber, parseNumberToken } from './numbers.ts';

const SEPARATORS = new Set(['and', 'aur', 'um', 'matrum', 'mattrum', '&']);
const BILL_WORDS = new Set(['bill', 'bil', 'bills', 'beel']);
const NUMBER_PREFIX = new Set(['number', 'no', 'num', 'nambar', 'numbar']);
const READY_WORDS = new Set(['ready', 'redi', 'tayar', 'thayar', 'tayyar']);
const READY_TAIL = new Set(['ah', 'aachu', 'aayiduchu', 'aayiduchi', 'hai', 'ho', 'gaya', 'gayi', 'please', 'pls', 'ji']);
/** Allowed between the code and the ready word: "4821 is ready", "4821 hai tayar". */
const READY_LINK = new Set(['is', 'hai', 'aachu', 'ho', 'now']);
const PICKUP_WORDS = new Set(['pickup', 'pikup', 'picup', 'pickupu', 'collect']);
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

/** "[order] 4821 pickup", "pickup [order] 4821", "4821 pick up". */
function tryOrderPickup(cl: string[], i: number): Matched | null {
  const pickupAt = (k: number): number => (PICKUP_WORDS.has(cl[k] ?? '') ? 1 : cl[k] === 'pick' && cl[k + 1] === 'up' ? 2 : 0);
  const j = afterOrderPrefix(cl, i);
  const code = cl[j];
  if (isCode(code)) {
    const p = pickupAt(j + 1);
    if (p > 0) {
      let len = j + 1 + p - i;
      while (COMMAND_TAIL.has(cl[i + len] ?? '')) len++;
      return { len, command: { kind: 'order_pickup', order_code: code } };
    }
  }
  const p = pickupAt(i);
  if (p > 0) {
    const k = afterOrderPrefix(cl, i + p);
    const c = cl[k];
    if (isCode(c)) return { len: k + 1 - i, command: { kind: 'order_pickup', order_code: c } };
  }
  return null;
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

function emitItems(buf: string[], out: Segment[]): void {
  if (buf.length === 0) return;
  for (const words of splitItems(buf)) {
    const raw = words.join(' ');
    const chunk = parseChunk(raw);
    const hasContent = chunk.normalised.length > 0;
    if (hasContent) out.push({ type: 'item', raw, chunk });
  }
}

/** Split a transcript into bill commands and item chunks, in spoken order. */
export function segmentUtterance(text: string): Segment[] {
  const out: Segment[] = [];
  for (const piece of splitPieces(text)) {
    const words = piece.split(/\s+/).filter(Boolean);
    const cl = words.map(clean);
    let buf: string[] = [];
    const flush = (): void => {
      emitItems(buf, out);
      buf = [];
    };
    let i = 0;
    while (i < words.length) {
      const c = cl[i] as string;
      if (SEPARATORS.has(c)) {
        flush();
        i++;
        continue;
      }
      const m = tryOrderReady(cl, i) ?? tryOrderPickup(cl, i) ?? tryBill(cl, i) ?? tryBareClose(cl, i);
      if (m) {
        flush();
        if (m.command) out.push({ type: 'command', raw: words.slice(i, i + m.len).join(' '), command: m.command });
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
