// Round 4 owner phrases, recognised deterministically by segment.ts (owner mode only):
//   navigate        "stock kaattu", "orders dikhao", "open settings", "bill screen"
//   query_expiring  "enna expire aagudhu", "kya expire ho raha hai", "what is expiring"
//   set_price       "Surf rate 62", "Parle-G vilai pathu rubai", "sugar ka rate 46 karo", "onnu 50 rs"
//   add_product     "pudhu item add pannu: Tiger biscuit, anju rubai, irupadhu packet"
//   expiry          "..., expiry naalaikku", "expiry 15 December", "best before March"
//   deictic         "idha", "ye", "this", "indha" (the camera names the product)
// Every word list is matched on cleaned lowercase words. Pure, no imports beyond the language core.
import type { NewProductDraft } from '../contracts/lang.ts';
import type { Unit } from '../contracts/types.ts';
import { isFillerWord } from './normalise.ts';
import { NUMBER_WORDS } from './numbers.ts';

// ---- navigate ---------------------------------------------------------------------------------
const SCREEN_OF: Readonly<Record<string, Screen>> = {
  stock: 'stock', stocks: 'stock', inventory: 'stock', sarakku: 'stock',
  orders: 'orders', order: 'orders', inbox: 'orders', aardar: 'orders', ordar: 'orders',
  settings: 'settings', setting: 'settings', settingsu: 'settings',
  counter: 'counter', billing: 'counter', bill: 'counter', bills: 'counter', kaunter: 'counter',
  // Distributor mode (0023): the Supply screen.
  supply: 'supply', supplies: 'supply', saplai: 'supply', suplai: 'supply', distributor: 'supply', restock: 'supply',
};
const NAV_VERB = new Set([
  'kaattu', 'kaatu', 'kattu', 'kaattunga', 'kaatunga', 'kaatungo', 'dikhao', 'dikha', 'dikhado', 'dikhaiye', 'dekho', 'dekhao',
  'open', 'show', 'kholo', 'khol', 'goto', 'go', 'po', 'poo', 'ponga', 'chalo', 'screen', 'page', 'tab', 'list', 'thira', 'thirappu',
]);
const NAV_GLUE = new Set(['to', 'the', 'my', 'me', 'mein', 'ku', 'la', 'ka', 'ki', 'pe', 'par', 'please', 'pls', 'le', 'jao', 'karo', 'pannu']);
/** Verbs strong enough to make a bare screen word a navigation ("stock kaattu" yes, "stock list" too). */

export type Screen = 'counter' | 'orders' | 'stock' | 'settings' | 'supply';

/** Whole-phrase navigation, or null. `words`: cleaned, politeness removed. */
export function matchNavigate(words: readonly string[]): Screen | null {
  if (words.length < 2) return null;
  let screen: Screen | null = null;
  let verb = false;
  for (const w of words) {
    const s = SCREEN_OF[w];
    if (s) {
      if (screen && screen !== s) return null;
      screen = s;
    } else if (NAV_VERB.has(w)) verb = true;
    else if (!NAV_GLUE.has(w)) return null;
  }
  return screen && verb ? screen : null;
}

// ---- query_expiring ---------------------------------------------------------------------------
const EXPIRE_WORDS = new Set(['expire', 'expiry', 'expiring', 'expires', 'expired', 'expairy', 'ekspayar', 'kaalavadhi', 'kalavadhi']);
const EXPIRING_Q = new Set([
  'enna', 'edhu', 'ethu', 'edhellam', 'kya', 'kaun', 'konsa', 'kaunsa', 'kitne', 'what', 'which', 'is', 'are', 'items', 'item', 'products',
  'stuff', 'saaman', 'porul', 'porulgal', 'list', 'show', 'kaattu', 'dikhao', 'sollu', 'batao', 'soon', 'this', 'week', 'going', 'to',
  'aagudhu', 'aaguthu', 'aagum', 'aaga', 'aagapogudhu', 'aagapoguthu', 'pogudhu', 'poguthu', 'ho', 'raha', 'rahe', 'rahi', 'hone', 'wala',
  'wale', 'hai', 'hain', 'se', 'getting', 'about', 'are', 'any', 'anything', 'inniku', 'naalaikku', 'jaldi', 'seekiram', 'irukku',
]);
const EXPIRING_QUESTION = new Set(['enna', 'edhu', 'ethu', 'edhellam', 'kya', 'kaun', 'konsa', 'kaunsa', 'what', 'which', 'list', 'show', 'kaattu', 'dikhao', 'any', 'anything', 'sollu', 'batao']);

export function matchQueryExpiring(words: readonly string[]): boolean {
  if (!words.some((w) => EXPIRE_WORDS.has(w))) return false;
  if (!words.some((w) => EXPIRING_QUESTION.has(w))) return false;
  return words.every((w) => EXPIRE_WORDS.has(w) || EXPIRING_Q.has(w));
}

// ---- expiry marker ------------------------------------------------------------------------------
const EXPIRY_MARK = new Set(['expiry', 'expire', 'expires', 'expiring', 'exp', 'expairy', 'ekspayar', 'kaalavadhi', 'kalavadhi']);

/** Where an expiry phrase starts in a piece: "expiry naalaikku", "best before March", "use by 15/12". */
export function findExpiryMarker(cl: readonly string[]): { at: number; len: number } | null {
  for (let i = 0; i < cl.length; i++) {
    const w = cl[i] as string;
    if (EXPIRY_MARK.has(w)) {
      let len = 1;
      while (['date', 'dated', 'is', 'hai', 'on', 'aagum', 'aagudhu', 'tak', 'till', 'until'].includes(cl[i + len] ?? '')) len++;
      return { at: i, len };
    }
    if ((w === 'best' && cl[i + 1] === 'before') || (w === 'use' && cl[i + 1] === 'by')) return { at: i, len: 2 };
  }
  return null;
}

// ---- deictic ------------------------------------------------------------------------------------
const DEICTIC = new Set(['idha', 'idhu', 'ithu', 'itha', 'idhai', 'indha', 'intha', 'inda', 'ye', 'yeh', 'yah', 'ise', 'isko', 'this', 'these', 'it', 'ivai', 'ivanga']);

export function isDeicticWord(w: string): boolean {
  return DEICTIC.has(w);
}

// ---- numbers ------------------------------------------------------------------------------------
const TENS = new Set([20, 30, 40, 50, 60, 70, 80, 90]);

/** A number at cl[i]: digits ("62", "62.50"), number words, "irupadhu anju" / "twenty five" (= 25). */
export function readNumberAt(cl: readonly string[], i: number): { value: number; len: number } | null {
  const w = cl[i];
  if (w === undefined) return null;
  let value: number | null = null;
  if (/^\d+(\.\d+)?$/.test(w)) value = Number(w);
  else if (NUMBER_WORDS[w] !== undefined) value = NUMBER_WORDS[w] as number;
  if (value === null) return null;
  let len = 1;
  const next = cl[i + 1];
  const nv = next !== undefined && !/^\d/.test(w) ? NUMBER_WORDS[next] : undefined;
  if (TENS.has(value) && nv !== undefined && Number.isInteger(nv) && nv >= 1 && nv <= 9) {
    value += nv;
    len = 2;
  } else if (value >= 1 && value <= 9 && (next === 'hundred' || next === 'nooru' || next === 'sau')) {
    value *= 100;
    len = 2;
  }
  return { value, len };
}

// ---- set_price ----------------------------------------------------------------------------------
export const PRICE_WORDS = new Set(['rate', 'raate', 'ret', 'vilai', 'velai', 'vela', 'vilaai', 'daam', 'dam', 'price', 'keemat', 'kimat', 'kimmat', 'qeemat']);
export const CURRENCY_WORDS = new Set([
  'rs', 'rupees', 'rupee', 'rupay', 'rupaye', 'rupaiye', 'rupaiya', 'rupiya', 'rupaya', 'rubai', 'rubaai', 'roobai', 'rupai', 'ruba', 'rupa', 'inr', 'bucks',
]);
const PRICE_LINK = new Set(['ka', 'ki', 'ke', 'oda', 'ode', 'is', 'to', 'hai', 'nu', 'ah', 'aa', 'ku', 'la', 'per', 'each', 'set', 'make', 'now', 'ippo', 'ab']);
const PRICE_VERB = new Set([
  'karo', 'kar', 'kardo', 'do', 'pannu', 'pannunga', 'podu', 'podunga', 'aakku', 'aakkunga', 'aakunga', 'vai', 'vachuko', 'set', 'change',
  'make', 'maathu', 'maatru', 'badlo', 'badal', 'update', 'it', 'become', 'rakho', 'rakh', 'kardijiye',
]);
/** "onnu 50 rs" = 50 rupees for one: per-unit words that are not the product. */
const PER_ONE = new Set(['onnu', 'oru', 'ek', 'one', 'per', 'each', 'piece', 'packet', 'kilo', 'kg', 'ku', 'ka', 'ki', 'ke']);

export interface PriceParse {
  price_paise: number;
  /** The words that are left to name the product (raw spelling), possibly empty. */
  productWords: string[];
}

/** "130g", "1kg", "500ml" written as one word. */
const GLUED_SIZE = /^\d+(?:\.\d+)?(?:g|gm|gms|kg|kgs|ml|l|ltr)$/;

const isCurrencyRaw = (raw: string | undefined): boolean => raw !== undefined && /^₹/.test(raw);

/**
 * A price statement, or null. Requires a number plus a price word ("rate", "vilai", "daam"), or a
 * number with a currency word and nothing else naming a product ("onnu 50 rs").
 */
export function parsePricePiece(words: readonly string[], cl: readonly string[]): PriceParse | null {
  const hasPriceWord = cl.some((w) => PRICE_WORDS.has(w));
  const nums: { at: number; value: number; len: number }[] = [];
  for (let i = 0; i < cl.length; ) {
    const n = readNumberAt(cl, i);
    if (n) {
      // "nooru pathinanju", "ek sau das", "one hundred fifteen" = 115 / 110 / 115, never 100.
      const tail = !/^\d/.test(cl[i] as string) && n.value >= 100 && n.value < 1000 && n.value % 100 === 0 && !/^\d/.test(cl[i + n.len] ?? '') ? readNumberAt(cl, i + n.len) : null;
      const whole = tail && Number.isInteger(tail.value) && tail.value >= 1 && tail.value < 100 ? { value: n.value + tail.value, len: n.len + tail.len } : n;
      nums.push({ at: i, ...whole });
      i += whole.len;
    } else i++;
  }
  if (nums.length === 0) return null;
  const followedByCurrency = (n: { at: number; len: number }): boolean => CURRENCY_WORDS.has(cl[n.at + n.len] ?? '') || isCurrencyRaw(words[n.at]);
  const hasCurrency = nums.some(followedByCurrency);
  if (!hasPriceWord && !hasCurrency) return null;

  // Live fix 3: "Surf Excel 1 kg rate 115", "Surf rate 500 g 60": a number with a measure is the pack
  // size, never the rate (unless it is the only number: "sugar rate 46 kilo").
  const isSize = (n: { at: number; len: number }): boolean => MEASURE_UNITS[cl[n.at + n.len] ?? ''] !== undefined;
  let pick = nums.find(followedByCurrency);
  if (!pick) {
    const pw = cl.findIndex((w) => PRICE_WORDS.has(w));
    const rates = nums.some((n) => !isSize(n)) ? nums.filter((n) => !isSize(n)) : nums;
    const skip = new Set(nums.filter((n) => !rates.includes(n)).flatMap((n) => Array.from({ length: n.len + 1 }, (_, k) => n.at + k)));
    pick = rates.find((n) => n.at > pw && cl.slice(pw + 1, n.at).every((w, k) => PRICE_LINK.has(w) || skip.has(pw + 1 + k))) ?? rates[rates.length - 1];
  }
  if (!pick) return null;
  const used = new Set<number>();
  for (let k = 0; k < pick.len; k++) used.add(pick.at + k);
  if (CURRENCY_WORDS.has(cl[pick.at + pick.len] ?? '')) used.add(pick.at + pick.len);
  const size = new Set<number>();
  for (const n of nums) if (n !== pick && isSize(n)) for (let k = 0; k <= n.len; k++) size.add(n.at + k);
  cl.forEach((w, i) => {
    if (!used.has(i) && GLUED_SIZE.test(w)) size.add(i);
  });
  const rest: string[] = [];
  const sized: { at: number; word: string }[] = [];
  cl.forEach((w, i) => {
    if (size.has(i)) {
      sized.push({ at: i, word: words[i] as string });
      return;
    }
    if (used.has(i) || PRICE_WORDS.has(w) || CURRENCY_WORDS.has(w) || PRICE_LINK.has(w) || PRICE_VERB.has(w)) return;
    rest.push(words[i] as string);
  });
  const naming = rest.filter((w) => {
    const c = w.toLowerCase().replace(/[^a-z0-9ऀ-෿-]/g, '');
    return c && !PER_ONE.has(c) && readNumberAt([c], 0) === null && !isFillerWord(c);
  });
  // Currency alone ("onnu 50 rs") is a price only when nothing names a product; with a product and
  // no price word ("10 rupees wala Parle-G") it is an ordinary bill item.
  if (!hasPriceWord && naming.length > 0) return null;
  // The pack size goes with the name ("Surf Excel 1 kg"), so the matcher picks that pack.
  return { price_paise: Math.round(pick.value * 100), productWords: naming.length ? [...naming, ...sized.map((x) => x.word)] : naming };
}

// ---- add_product --------------------------------------------------------------------------------
const NEW_WORDS = new Set(['pudhu', 'puthu', 'pudhiya', 'puthiya', 'naya', 'nayi', 'naye', 'new']);
const ITEM_WORDS = new Set(['item', 'items', 'product', 'porul', 'saaman', 'saman', 'samaan', 'cheez', 'maal']);
const NEW_DROP = new Set([
  ...NEW_WORDS, ...ITEM_WORDS, 'add', 'pannu', 'panniko', 'pannikko', 'pannunga', 'karo', 'kar', 'kardo', 'do', 'podu', 'sethu', 'serthu',
  'sethuko', 'serthuko', 'list', 'la', 'mein', 'me', 'in', 'to', 'the', 'a', 'ek', 'oru', 'hai', 'name', 'per', 'peyar',
]);
export const PACK_UNITS = new Set(['packet', 'packets', 'paaket', 'paket', 'pack', 'packs', 'pkt', 'pkts', 'pcs', 'pc', 'piece', 'pieces', 'dabba', 'dabbe', 'box', 'boxes', 'bottle', 'bottles']);
export const MEASURE_UNITS: Readonly<Record<string, Unit>> = {
  g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g', kg: 'kg', kilo: 'kg', kilos: 'kg', kgs: 'kg', ml: 'ml', l: 'l', litre: 'l', liter: 'l',
  litres: 'l', ltr: 'l',
};
export const MRP_WORDS = new Set(['mrp', 'emarpi', 'mrpi']);
export const LOOSE_WORDS = new Set(['loose', 'loosu', 'khula', 'khulla']);

/** "pudhu item", "naya item", "new product": the piece opens an add_product. */
export function startsNewProduct(cl: readonly string[]): boolean {
  return cl.some((w, i) => NEW_WORDS.has(w) && ITEM_WORDS.has(cl[i + 1] ?? ''));
}

/** Parse the words of an add_product (all its pieces joined): name, price, MRP, quantity, pack size. */
export function parseNewProduct(words: readonly string[]): { draft: NewProductDraft; deictic: boolean } {
  const cl = words.map((w) => w.toLowerCase().replace(/^[^a-z0-9ऀ-෿₹]+|[^a-z0-9ऀ-෿]+$/g, '').replace(/^₹/, ''));
  const draft: NewProductDraft = { name: '', pack_size: null, unit: null, is_loose: false, price_paise: null, mrp_paise: null, qty: null };
  const name: string[] = [];
  let pendingMoney: 'price' | 'mrp' | null = null;
  for (let i = 0; i < cl.length; ) {
    const c = cl[i] as string;
    if (!c) {
      i++;
      continue;
    }
    if (MRP_WORDS.has(c)) {
      pendingMoney = 'mrp';
      i++;
      continue;
    }
    if (PRICE_WORDS.has(c)) {
      pendingMoney = 'price';
      i++;
      continue;
    }
    if (LOOSE_WORDS.has(c)) {
      draft.is_loose = true;
      i++;
      continue;
    }
    const n = readNumberAt(cl, i);
    if (n) {
      const next = cl[i + n.len] ?? '';
      const money = CURRENCY_WORDS.has(next) || isCurrencyRaw(words[i]);
      if (money || pendingMoney) {
        const paise = Math.round(n.value * 100);
        if (pendingMoney === 'mrp') draft.mrp_paise = paise;
        else if (draft.price_paise === null) draft.price_paise = paise;
        else draft.mrp_paise ??= paise;
        pendingMoney = null;
        i += n.len + (CURRENCY_WORDS.has(next) ? 1 : 0);
        continue;
      }
      if (PACK_UNITS.has(next)) {
        draft.qty = n.value;
        i += n.len + 1;
        continue;
      }
      const mu = MEASURE_UNITS[next];
      if (mu) {
        draft.pack_size = n.value;
        draft.unit = mu;
        i += n.len + 1;
        continue;
      }
      draft.qty ??= n.value;
      i += n.len;
      continue;
    }
    // "kilo 60 rubai": a unit with no number before it is "per kilo", not part of the name.
    if (MEASURE_UNITS[c] && c.length > 2) {
      if (draft.is_loose || draft.pack_size === null) draft.unit ??= MEASURE_UNITS[c] as Unit;
      i++;
      continue;
    }
    if (CURRENCY_WORDS.has(c) || NEW_DROP.has(c) || isFillerWord(c) || PACK_UNITS.has(c)) {
      i++;
      continue;
    }
    name.push((words[i] as string).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''));
    i++;
  }
  const deictic = name.length > 0 && name.every((w) => DEICTIC.has(w.toLowerCase()));
  draft.name = deictic ? '' : name.filter(Boolean).join(' ');
  if (draft.is_loose) {
    draft.unit ??= 'kg';
    draft.pack_size = null;
  }
  return { draft, deictic };
}

/** Words dropped from a stock-receipt piece in round 4 ("add panniko", "vandhu iruku", "load la"). */
export const RECEIVE_EXTRA_DROP = [
  'panniko', 'pannikko', 'pannu', 'pannunga', 'vandhu', 'vanthu', 'iruku', 'irukku', 'ho', 'gaya', 'lo', 'le', 'la',
  // reliability fix 4: "came in", "pathu number", "note pannikko", "stock update", "kar do" ("do" stays: it can be 2)
  'in', 'number', 'numbers', 'note', 'update', 'kar',
];
