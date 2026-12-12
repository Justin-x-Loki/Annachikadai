// "Take it off" sentences at the counter (owner, not the scan sheet).
//
// Live bug: "last item cancel" went to the model, which cancelled the whole 6-line bill. A bill is
// now cancelled only when the words NAME the bill as the thing to cancel; everything else said with a
// remove word is about one line:
//   "bill cancel", "Bill 2 cancel", "bill-a cancel pannu", "cancel bill 2"      -> the bill
//   "last item cancel", "kadaisi item venaam", "last wala hatao", "adha venaam" -> the last line
//   "Maggi venaam", "Surf remove pannu", "hatao Parle-G", "Bill 2 Maggi cancel" -> that item's line
//   "cancel", "venaam", "ellaam cancel", "last bill cancel", "rendu cancel"     -> not clear: ask
import type { BillNo } from '../contracts/types.ts';
import { parseNumber, parseNumberToken } from './numbers.ts';

export type RemoveReading =
  | { kind: 'cancel_bill'; bill_no: BillNo | null }
  | { kind: 'remove_last'; bill_no: BillNo | null }
  | { kind: 'item'; words: string[]; bill_no: BillNo | null }
  | { kind: 'unclear' };

const CANCEL = new Set(['cancel', 'cancelled', 'canceled', 'cancle', 'kainsil', 'raddu', 'radhu', 'ratthu', 'raddhu']);
/** "nikalo" is left to the model: at a counter it is also "take one out (and give it)". */
const REMOVE = new Set([
  ...CANCEL, 'remove', 'removed', 'remov', 'rimoov', 'delete', 'deleted', 'dileet', 'hatao', 'hataao', 'hatado', 'hatana', 'hataana', 'hatadijiye', 'hata',
  'venaam', 'venam', 'wenaam', 'vendaam', 'vendam', 'venda', 'vendaa',
]);
/** Verb endings, politeness and small talk around a remove word. */
const TAIL = new Set([
  'pannu', 'pannunga', 'pannungo', 'panniru', 'pannirunga', 'pannidu', 'pannidunga', 'pannidungo', 'pannikko', 'panniko', 'pannikonga', 'pannalam', 'seyyu', 'seiyu',
  'karo', 'kardo', 'kar', 'karna', 'kariye', 'kijiye', 'kijie', 'kardijiye', 'do', 'de', 'dena', 'dedo', 'dijiye', 'dijie',
  'please', 'pls', 'ok', 'okay', 'seri', 'sari', 'anna', 'bhaiya', 'bhai', 'sir', 'ji', 'pa', 'paa', 'illa', 'illai', 'no', 'nahi', 'nahin', 'the', 'now', 'ippo', 'abhi',
]);
// "pillai" / "pilla": பில்லை / பில்ல ("the bill") as it is romanised; only ever read next to a cancel word.
const BILL = new Set(['bill', 'bil', 'bills', 'beel', 'pillai', 'pilla']);
const BILL_NUMBER_WORD = new Set(['number', 'no', 'num', 'nambar', 'numbar']);
/** "bill-a", "bill ko": the bill itself. */
const CASE_OBJECT = new Set(['a', 'ai', 'ah', 'ko', 'ka', 'yai']);
/** "bill-la", "bill se": a place, so something ON the bill is meant. */
const CASE_PLACE = new Set(['la', 'le', 'il', 'ile', 'lendhu', 'lerndhu', 'irundhu', 'irunthu', 'mein', 'me', 'se', 'from', 'on', 'in', 'pe', 'par']);
const LAST = new Set(['last', 'lasta', 'laast', 'aakhiree', 'kadaisi', 'kadasi', 'kadesi', 'kadaisiya', 'pichla', 'pichhla', 'pichli', 'aakhri', 'akhri', 'aakhiri', 'akhiri', 'previous', 'latest']);
/** "item", "wala": what "last" / "that" goes with. */
const THING = new Set(['item', 'itam', 'aitam', 'ittam', 'aittam', 'aaitam', 'aitem', 'vaala', 'one', 'onnu', 'ondru', 'wala', 'wali', 'vala', 'waala', 'line', 'entry', 'porul', 'saaman', 'saman', 'samaan', 'product']);
const THAT = new Set([
  'adha', 'adhu', 'atha', 'athu', 'adhai', 'idha', 'idhu', 'itha', 'ithu', 'idhai', 'andha', 'antha', 'indha', 'intha', 'that', 'this', 'it',
  'ye', 'yeh', 'yah', 'wo', 'woh', 'vo', 'ise', 'isko', 'isse', 'use', 'usko', 'is', 'us',
]);
const ALL = new Set(['all', 'ellam', 'ellaam', 'ellame', 'ellaame', 'sab', 'sabhi', 'sabko', 'sara', 'saara', 'saare', 'poora', 'pura', 'full', 'fulla', 'whole', 'entire', 'muzhu', 'muzhusa', 'everything', 'mottha']);
const CLOSE = new Set(['close', 'closed', 'clos', 'band', 'bandh', 'mudinjathu', 'mudinjadhu', 'mudinchu']);
const SEPARATORS = new Set(['and', 'aur', 'um', 'matrum', 'mattrum', '&']);

/** Words of these sentences, so that no spelling repair turns them into a product (prenormalise.ts). */
export const isRemoveVocabulary = (w: string): boolean => REMOVE.has(w) || LAST.has(w) || ALL.has(w) || THAT.has(w);

const isNumber = (w: string): boolean => parseNumberToken(w) !== null;

/** Length of the remove words at i (0 = none): "hata do" and "nahi chahiye" are two words. */
function removeAt(cl: readonly string[], i: number): number {
  if (REMOVE.has(cl[i] ?? '')) return 1;
  if ((cl[i] === 'nahi' || cl[i] === 'nahin' || cl[i] === 'naheen') && (cl[i + 1] === 'chahiye' || cl[i + 1] === 'chaahie')) return 2;
  return 0;
}

export const hasRemoveWord = (cl: readonly string[]): boolean => cl.some((_, i) => removeAt(cl, i) > 0);

/** Nothing but the remove word itself and its ending ("cancel pannu", "venaam"). */
export function isOnlyRemoveWords(cl: readonly string[]): boolean {
  if (!hasRemoveWord(cl)) return false;
  return cl.every((w, i) => !w || TAIL.has(w) || w === 'chahiye' || w === 'chaahie' || removeAt(cl, i) > 0);
}

const REFUSAL = new Set(['no', 'nahi', 'nahin', 'nai', 'illa', 'illai', 'ok', 'okay', 'seri', 'sari', 'anna', 'ji', 'sir']);
/** "no, Surf hatao": the "no" says nothing more than the sentence after it. */
export const isRefusal = (cl: readonly string[]): boolean => cl.length > 0 && cl.every((w) => REFUSAL.has(w));

/** "bill-a" / "bill2-la" written as one word: bill, number, case. */
function splitBillWords(words: readonly string[], cl: readonly string[]): { words: string[]; cl: string[] } {
  const w: string[] = [];
  const c: string[] = [];
  cl.forEach((x, i) => {
    const m = /^(bill|bil|bills|beel)[\s-]?(\d)?(?:-?([a-z]+))?$/.exec(x);
    if (m && x !== m[1] && (m[3] === undefined || CASE_OBJECT.has(m[3]) || CASE_PLACE.has(m[3]))) {
      const bits = [m[1], m[2], m[3]].filter((p): p is string => !!p);
      w.push(...bits);
      c.push(...bits);
      return;
    }
    // "2-la", "two-la": the bill number's own case ending.
    const n = /^([a-z0-9]+)-([a-z]+)$/.exec(x);
    if (n && BILL.has(c[c.length - 1] ?? '') && isNumber(n[1] as string) && (CASE_PLACE.has(n[2] as string) || CASE_OBJECT.has(n[2] as string))) {
      w.push(n[1] as string, n[2] as string);
      c.push(n[1] as string, n[2] as string);
      return;
    }
    w.push(words[i] as string);
    c.push(x);
  });
  return { words: w, cl: c };
}

/** "Maggi-a", "Surf-ai" -> "Maggi", "Surf" ("Parle-G" keeps its G). */
const stripCase = (w: string): string => w.replace(/^([a-z]{3,})-(?:a|ai|ah|ya|yai|va|vai|ko|um)$/i, '$1');

/**
 * Reads one spoken piece that has a remove word. Null = no remove word, or a sentence this does not
 * settle and that is read as before (several things in one breath, with numbers).
 */
export function parseRemovePiece(rawWords: readonly string[], rawCl: readonly string[]): RemoveReading[] | null {
  if (!hasRemoveWord(rawCl)) return null;
  const { words, cl } = splitBillWords(rawWords, rawCl);
  const unclear: RemoveReading[] = [{ kind: 'unclear' }];
  // "bill close venaam", "close cancel": the close is what is not wanted. Never close, never cancel.
  if (cl.some((w) => CLOSE.has(w))) return unclear;
  if (cl.some((w) => /^\d{4}$/.test(w))) return unclear; // an order code, not a line

  // ---- which bill, and is the bill itself the thing to cancel?
  let billNo: BillNo | null = null;
  let billSaid = false;
  let billIsPlace = false;
  let billNextToCancel = false;
  const used = new Set<number>();
  const verbs = new Set<number>();
  cl.forEach((_, i) => {
    const n = removeAt(cl, i);
    for (let k = 0; k < n; k++) verbs.add(i + k);
  });
  for (let i = 0; i < cl.length; i++) {
    if (!BILL.has(cl[i] ?? '')) continue;
    billSaid = true;
    used.add(i);
    let j = i + 1;
    while (BILL_NUMBER_WORD.has(cl[j] ?? '')) used.add(j++);
    const n = cl[j] !== undefined ? parseNumber(cl[j] as string, true) : null;
    if (n !== null && Number.isInteger(n) && n >= 1 && n <= 5) {
      billNo = n as BillNo;
      used.add(j++);
    }
    if (CASE_PLACE.has(cl[j] ?? '')) {
      billIsPlace = true;
      used.add(j++);
      if (CASE_PLACE.has(cl[j] ?? '')) used.add(j++); // "bill-la irundhu"
    } else if (CASE_OBJECT.has(cl[j] ?? '')) used.add(j++);
    let before = i - 1;
    while (THAT.has(cl[before] ?? '') || ALL.has(cl[before] ?? '') || cl[before] === 'the') before--;
    if (!billIsPlace && (CANCEL.has(cl[j] ?? '') || CANCEL.has(cl[before] ?? ''))) billNextToCancel = true;
  }

  const isRest = (i: number): boolean => !used.has(i) && !verbs.has(i) && !TAIL.has(cl[i] as string) && cl[i] !== '';
  const rest = cl.map((_, i) => i).filter(isRest);
  const restWords = rest.map((i) => cl[i] as string);
  const only = (set: ReadonlySet<string>, ...more: ReadonlySet<string>[]): boolean => restWords.every((w) => set.has(w) || more.some((s) => s.has(w)));

  if (billSaid && !billIsPlace && only(THAT, ALL)) return [{ kind: 'cancel_bill', bill_no: billNo }];
  // "last bill cancel": which one is the last?
  if (billNextToCancel && restWords.length > 0 && only(LAST, THING)) return billNo !== null ? [{ kind: 'cancel_bill', bill_no: billNo }] : unclear;
  // "rendu Maggi, bill cancel" in one breath: the bill is named, the rest is read as before.
  if (billNextToCancel) return null;

  if (restWords.length === 0 || (only(ALL, THAT) && restWords.some((w) => ALL.has(w)))) return unclear;
  if (restWords.some((w) => LAST.has(w) || THAT.has(w)) && only(LAST, THAT, THING)) return [{ kind: 'remove_last', bill_no: billNo }];
  if (only(THING) || restWords.every((w) => isNumber(w) || LAST.has(w) || THING.has(w) || w === 'items')) return unclear;

  // ---- items: words on ONE side of the remove word ("Maggi venaam", "cancel Maggi"), or a list
  // without numbers before it ("Surf aur Maggi hatao").
  const first = Math.min(...verbs);
  const last = Math.max(...verbs);
  const beforeVerb = rest.some((i) => i < first);
  const afterVerb = rest.some((i) => i > last);
  const between = rest.some((i) => i > first && i < last);
  const parts: number[][] = [[]];
  cl.forEach((w, i) => {
    if (SEPARATORS.has(w)) parts.push([]);
    else if (isRest(i) && !LAST.has(w) && !THAT.has(w) && !(THING.has(w) && !isNumber(w))) (parts[parts.length - 1] as number[]).push(i);
  });
  const named = parts.filter((p) => p.length > 0);
  const numbers = named.length > 1 && named.some((p) => p.some((i) => isNumber(cl[i] as string)));
  if ((beforeVerb && afterVerb) || between || numbers || named.length === 0) {
    return [...verbs].some((i) => CANCEL.has(cl[i] as string)) || named.length === 0 ? unclear : null;
  }
  return named.map((p) => ({ kind: 'item' as const, words: p.map((i) => stripCase(words[i] as string)), bill_no: billNo }));
}
