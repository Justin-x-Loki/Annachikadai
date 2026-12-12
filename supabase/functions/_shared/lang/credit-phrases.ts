// "Put it on credit" words, as said right after "Bill 1 close" (live bug: "khata-la podu" was matched
// to Tata Tea / Chana Dal). Used by segment.ts (mark_paid) and prenormalise.ts (never "repaired"
// into a product word).

/** One word that means credit by itself, with the spellings Tamil / Hindi script romanises to. */
export const CREDIT_WORDS: readonly string[] = [
  'credit', 'kredit', 'kiredit', 'kadan', 'kadhan', 'kadanu', 'kadanla', 'kadanle', 'udhaar', 'udhar', 'udhari', 'udhaari', 'udhaaree',
  'khata', 'khaata', 'khate', 'khaate', 'khatha', 'khatala', 'baaki', 'baki', 'baakee', 'paakki', 'pakki',
];
/** "kanakku-la podu", "kanakkula ezhudhu": on the account. "kanakku" alone or "kanakku sollu" is the
 *  day's account (briefing), so it needs its "-la" or "podu". */
const ACCOUNT_WORDS = new Set(['kanakku', 'kanaku', 'kanakula', 'kanakkula', 'kanakkule']);
const ACCOUNT_TAIL = new Set(['la', 'le', 'il', 'podu', 'podunga', 'pottudu', 'pottudunga', 'ezhudhu', 'ezhuthu', 'ezhudhunga', 'ezhudhiko', 'vai', 'vei', 'sethuko', 'serthuko']);
/** "apparam tharen" (I will give it later), "baad mein dunga". */
const LATER_WORDS = new Set(['apparam', 'appuram', 'apram', 'aprom', 'appram', 'apparama', 'appurama', 'apuram', 'naalaikku', 'naalaiku', 'later', 'baad']);
const LATER_GIVE = new Set([
  'tharen', 'taren', 'thaaren', 'tharean', 'tharuven', 'tharuvaan', 'tharuvaanga', 'tharuvaar', 'tharaanga', 'tharom', 'tharuvom', 'tharu',
  'kudukkaren', 'kudukuren', 'kodukkaren', 'kudupaanga', 'dunga', 'doonga', 'dega', 'denge', 'dungi', 'pay',
]);
const LATER_LINK = new Set(['mein', 'me', 'men', 'panam', 'paisa', 'kaasu', 'paise', 'naan', 'avar', 'avanga', 'will', 'dhaan']);

const VOCABULARY = new Set([...CREDIT_WORDS, ...ACCOUNT_WORDS, ...LATER_WORDS, ...LATER_GIVE]);
export const isCreditVocabulary = (w: string): boolean => VOCABULARY.has(w);

/** True / false for the account and "later" phrases; null when the words start with neither. */
export function isCreditPhrase(t: readonly string[]): boolean | null {
  const head = t[0] ?? '';
  const tail = t.slice(1);
  if (ACCOUNT_WORDS.has(head)) return (tail.length > 0 || /l[ae]$/.test(head)) && tail.every((w) => ACCOUNT_TAIL.has(w));
  if (LATER_WORDS.has(head)) return tail.some((w) => LATER_GIVE.has(w)) && tail.every((w) => LATER_GIVE.has(w) || LATER_LINK.has(w));
  return null;
}
