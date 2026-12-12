// "Bill 1 total evlo", "total evlo", "kitna hua": read the bill total (live bug: "Lifebuoy Total"
// chips after 4 s). Only when every word of the piece belongs to the question, so "Lifebuoy Total
// rendu" stays an item and "total karo" stays a close.
import type { BillNo } from '../contracts/types.ts';
import { NUMBER_WORDS } from './numbers.ts';

const BILL = new Set(['bill', 'bil', 'beel', 'billu', 'pillu']);
const TOTAL = new Set(['total', 'tottal', 'totel', 'totalu', 'tottalu', 'moththam', 'mottham', 'motham', 'moththamaa', 'mothama', 'kul', 'amount']);
/** "how much": a question on its own. */
const ASK = new Set(['evlo', 'evalo', 'evlavu', 'evalavu', 'evvalavu', 'evvalo', 'yevlo', 'kitna', 'kitne', 'kitnaa', 'kitni', 'how', 'much']);
const LINK = new Set([
  'aachu', 'achu', 'aacchu', 'aaachu', 'aagudhu', 'aaguthu', 'aagum', 'varudhu', 'hua', 'huaa', 'ho', 'gaya', 'gayaa', 'hogaya', 'hai', 'bana', 'banaa',
  'enna', 'kya', 'what', 'whats', 'is', 'the', 'it', 'sollu', 'sollunga', 'bolo', 'batao', 'bataao', 'ka', 'ki', 'oda', 'ode', 'la', 'a', 'mein', 'number', 'no',
]);
const PLAIN_NUMBERS: Readonly<Record<string, number>> = { on: 1, van: 1 };

/** The bill asked about (null = the active one), or null when this is not a question for the total. */
export function parseTotalPiece(cl: readonly string[]): { bill_no: BillNo | null } | null {
  const w = cl.flatMap((x) => x.split(/[^a-z0-9]+/)).filter(Boolean);
  let bill_no: BillNo | null = null;
  let total = false;
  let ask = false;
  for (let i = 0; i < w.length; i++) {
    const x = w[i] as string;
    if (BILL.has(x)) {
      const next = w[i + 1] ?? '';
      const n = /^\d$/.test(next) ? Number(next) : (PLAIN_NUMBERS[next] ?? NUMBER_WORDS[next]);
      if (n !== undefined && Number.isInteger(n) && n >= 1 && n <= 5) {
        bill_no = n as BillNo;
        i++;
      }
    } else if (TOTAL.has(x)) total = true;
    else if (ASK.has(x)) ask = true;
    else if (!LINK.has(x)) return null;
  }
  return total || ask ? { bill_no } : null;
}
