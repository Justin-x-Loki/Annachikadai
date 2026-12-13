// Morning briefing script (round 3, F6 / F7; round 4 adds the expiry line). Pure: turns the
// get_briefing result into at most 70 words in English, Tamil or Hindi, with the expiring items
// just before the festival line, always ending on the festival line when there is one:
//   "Pongal is in 36 days. Last year you sold 3× the jaggery. You have 4 kg."
// Tamil and Hindi are written in their own script so the browser's ta-IN / hi-IN voices read them
// properly (same choice as the server echo, `_shared/voice/echo-text.ts`).
import type { Language, Unit } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import type {
  Briefing,
  BriefingFestival,
  BriefingFestivalItem,
  BriefingStockItem,
  ExpiringItem,
} from '@/lib/rpcTypes.ts';

import { expiringQty } from './expiry.ts';
import { cleanName } from './transcript.ts';

export const BRIEFING_MAX_WORDS = 70;
export const BRIEFING_FOOTNOTE = 'Sales history is simulated demo data.';

export interface BriefingScript {
  /** What the card shows. */
  text: string;
  /** What text-to-speech is given: the same words with symbols spelled out. */
  speech: string;
  words: number;
}

interface Words {
  greet: string;
  yesterday(total: string, bills: number): string;
  noBills: string;
  out(list: string, more: number): string;
  outCount(n: number): string;
  low(list: string, more: number): string;
  lowCount(n: number): string;
  orders(n: number): string;
  expiring(list: string, n: number, more: number): string;
  expiringCount(n: number): string;
  when(days: number): string;
  /** "5 already expired", "18 today", "2.5 kg tomorrow". `qty` already carries its unit. */
  qtyWhen(qty: string, days: number): string;
  festival(name: string, days: number): string;
  sold(uplift: string, item: string): string;
  have(qty: string, unit: string): string;
  none: string;
  fine: string;
  unit(unit: Unit, qty: number): string;
}

const WORDS: Record<Language, Words> = {
  en: {
    greet: 'Good morning.',
    yesterday: (t, n) => `Yesterday: ${t} from ${n} ${n === 1 ? 'bill' : 'bills'}.`,
    noBills: 'No bills yesterday.',
    out: (list, more) => `Out of stock: ${list}${more > 0 ? ` and ${more} more` : ''}.`,
    outCount: (n) => `Out of stock: ${n} ${n === 1 ? 'item' : 'items'}.`,
    low: (list, more) => `Low: ${list}${more > 0 ? ` and ${more} more` : ''}.`,
    lowCount: (n) => `Low: ${n} ${n === 1 ? 'item' : 'items'}.`,
    orders: (n) => `${n} ${n === 1 ? 'order' : 'orders'} waiting.`,
    expiring: (list, n, more) =>
      `${n} ${n === 1 ? 'item expires' : 'items expire'} this week: ${list}${more > 0 ? ` and ${more} more` : ''}.`,
    expiringCount: (n) => `${n} ${n === 1 ? 'item expires' : 'items expire'} this week.`,
    when: (d) => (d < 0 ? 'already expired' : d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`),
    qtyWhen: (q, d) => `${q} ${WORDS.en.when(d)}`,
    festival: (name, d) => (d <= 0 ? `${name} is today.` : d === 1 ? `${name} is tomorrow.` : `${name} is in ${d} days.`),
    sold: (u, item) => `Last year you sold ${u}× the ${item}.`,
    have: (q, unit) => `You have ${q} ${unit}.`,
    none: 'You have none.',
    fine: 'Stock looks fine for it.',
    unit: (u, q) => (u === 'pcs' ? (q === 1 ? 'pack' : 'packs') : u),
  },
  ta: {
    greet: 'வணக்கம்.',
    yesterday: (t, n) => `நேற்று விற்பனை ${t}, ${n} பில்.`,
    noBills: 'நேற்று பில் இல்லை.',
    out: (list, more) => `ஸ்டாக் இல்லை: ${list}${more > 0 ? `, மேலும் ${more}` : ''}.`,
    outCount: (n) => `ஸ்டாக் இல்லை: ${n} பொருள்.`,
    low: (list, more) => `குறைவாக உள்ளது: ${list}${more > 0 ? `, மேலும் ${more}` : ''}.`,
    lowCount: (n) => `குறைவாக உள்ளது: ${n} பொருள்.`,
    orders: (n) => `${n} ஆர்டர் காத்திருக்கிறது.`,
    expiring: (list, n, more) => `இந்த வாரம் ${n} பொருள் காலாவதி: ${list}${more > 0 ? `, மேலும் ${more}` : ''}.`,
    expiringCount: (n) => `இந்த வாரம் ${n} பொருள் காலாவதி.`,
    when: (d) => (d < 0 ? 'ஏற்கனவே காலாவதி' : d === 0 ? 'இன்று' : d === 1 ? 'நாளை' : `${d} நாளில்`),
    qtyWhen: (q, d) => (d < 0 ? `${q} ஏற்கனவே காலாவதி` : `${WORDS.ta.when(d)} ${q}`),
    festival: (name, d) => (d <= 0 ? `இன்று ${name}.` : d === 1 ? `நாளை ${name}.` : `${name} வர இன்னும் ${d} நாள்.`),
    sold: (u, item) => `போன வருடம் ${item} ${u} மடங்கு விற்றது.`,
    have: (q, unit) => `இப்போது ${q} ${unit} இருக்கு.`,
    none: 'இப்போது ஸ்டாக் இல்லை.',
    fine: 'ஸ்டாக் போதுமானது.',
    unit: (u) => ({ kg: 'கிலோ', g: 'கிராம்', l: 'லிட்டர்', ml: 'மில்லி', pcs: 'பாக்கெட்' })[u],
  },
  hi: {
    greet: 'नमस्ते.',
    yesterday: (t, n) => `कल की बिक्री ${t}, ${n} बिल.`,
    noBills: 'कल कोई बिल नहीं.',
    out: (list, more) => `स्टॉक खत्म: ${list}${more > 0 ? `, और ${more}` : ''}.`,
    outCount: (n) => `स्टॉक खत्म: ${n} आइटम.`,
    low: (list, more) => `कम बचा है: ${list}${more > 0 ? `, और ${more}` : ''}.`,
    lowCount: (n) => `कम बचा है: ${n} आइटम.`,
    orders: (n) => `${n} ऑर्डर बाकी.`,
    expiring: (list, n, more) => `इस हफ़्ते ${n} आइटम एक्सपायर होंगे: ${list}${more > 0 ? `, और ${more}` : ''}.`,
    expiringCount: (n) => `इस हफ़्ते ${n} आइटम एक्सपायर होंगे.`,
    when: (d) => (d < 0 ? 'एक्सपायर हो चुका' : d === 0 ? 'आज' : d === 1 ? 'कल' : `${d} दिन में`),
    qtyWhen: (q, d) => (d < 0 ? `${q} एक्सपायर हो चुके` : `${WORDS.hi.when(d)} ${q}`),
    festival: (name, d) => (d <= 0 ? `आज ${name} है.` : d === 1 ? `कल ${name} है.` : `${name} ${d} दिन में है.`),
    sold: (u, item) => `पिछले साल ${item} ${u} गुना बिका.`,
    have: (q, unit) => `अभी ${q} ${unit} है.`,
    none: 'अभी स्टॉक नहीं है.',
    fine: 'स्टॉक ठीक है.',
    unit: (u) => ({ kg: 'किलो', g: 'ग्राम', l: 'लीटर', ml: 'मिली', pcs: 'पैकेट' })[u],
  },
};

/** Everyday names for the Pongal basket's loose goods; everything else keeps its catalogue name. */
const LOCAL_NAMES: Record<string, Partial<Record<Language, string>>> = {
  'jaggery-loose': { ta: 'வெல்லம்', hi: 'गुड़' },
  'sugar-loose': { ta: 'சர்க்கரை', hi: 'चीनी' },
  'moong-dal-loose': { ta: 'பாசிப்பருப்பு', hi: 'मूंग दाल' },
  'rice-ponni-loose': { ta: 'பச்சரிசி', hi: 'कच्चा चावल' },
  'cashew-loose': { ta: 'முந்திரி', hi: 'काजू' },
};

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function num(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** 2.96 -> "3", 2.43 -> "2.5": spoken multiples in half steps. */
export function upliftText(uplift: number): string {
  return String(Math.round(uplift * 2) / 2);
}

export function itemName(item: { sku: string; name: string; is_loose: boolean }, lang: Language): string {
  const local = LOCAL_NAMES[item.sku]?.[lang];
  if (local) return local;
  const name = cleanName(item.name);
  // "the jaggery", but "the Aavin Ghee 500 ml".
  return lang === 'en' && item.is_loose ? name.toLowerCase() : name;
}

export function festivalName(f: Pick<BriefingFestival, 'name' | 'name_ta' | 'name_hi'>, lang: Language): string {
  return (lang === 'ta' ? f.name_ta : lang === 'hi' ? f.name_hi : null) ?? f.name;
}

function stockPhrase(w: Words, item: Pick<BriefingFestivalItem, 'stock' | 'unit'>): string {
  return item.stock <= 0 ? w.none : w.have(num(item.stock), w.unit(item.unit, item.stock));
}

/** The closing lines. Empty when no festival is near. */
export function festivalLines(b: Briefing, lang: Language): string[] {
  const w = WORDS[lang];
  const f = [...b.festivals].filter((x) => x.days_away >= 0).sort((a, c) => a.days_away - c.days_away)[0];
  if (!f) return [];
  const head = w.festival(festivalName(f, lang), f.days_away);
  const top = f.items[0];
  if (!top) return [head, w.fine];
  return [head, w.sold(upliftText(top.uplift), itemName(top, lang)), stockPhrase(w, top)];
}

/** "7 kg", "3 packs", "7 கிலோ": a festival item's stock with its unit word (the banner). */
export function stockQtyText(item: Pick<BriefingFestivalItem, 'stock' | 'unit'>, lang: Language): string {
  return `${num(item.stock)} ${WORDS[lang].unit(item.unit, item.stock)}`;
}

function stockList(w: Words, items: readonly BriefingStockItem[], lang: Language, withQty: boolean): string {
  return items
    .map((it) => (withQty ? `${itemName(it, lang)} ${num(it.stock)} ${w.unit(it.unit, it.stock)}` : itemName(it, lang)))
    .join(', ');
}

/** "Aavin Milk 500 ml" -> "Aavin Milk": the pack size is noise in a spoken list. */
export function shortName(name: string): string {
  const n = cleanName(name).replace(/\s+\d+(?:\.\d+)?\s*(?:g|kg|ml|l|L|pcs)$/i, '').trim();
  return n || cleanName(name);
}

/**
 * The expiring line, or null when none: "3 items expire this week: Aavin Milk: 5 already expired, …".
 * The count is how much carries that date (0021); without batches only the date is said.
 */
export function expiringLine(b: Pick<Briefing, 'expiring' | 'expiring_count'>, lang: Language, k = 3): string | null {
  const items: readonly ExpiringItem[] = b.expiring ?? [];
  const n = Math.max(b.expiring_count ?? 0, items.length);
  if (n <= 0) return null;
  const w = WORDS[lang];
  const shown = items.slice(0, k);
  if (shown.length === 0) return w.expiringCount(n);
  const list = shown
    .map((it) => {
      const n = expiringQty(it);
      if (n === null) return `${shortName(it.name)} ${w.when(it.days_left)}`;
      return `${shortName(it.name)}: ${w.qtyWhen(it.is_loose ? `${num(n)} ${w.unit(it.unit, n)}` : num(n), it.days_left)}`;
    })
    .join(', ');
  return w.expiring(list, n, n - shown.length);
}

/** The heads of the answer to "enna expire aagudhu". */
const EXPIRY_HEADS: Record<Language, { expired: string; soon: string; more: (n: number) => string }> = {
  en: { expired: 'Already expired', soon: 'Expiring soon', more: (n) => ` and ${n} more` },
  ta: { expired: 'ஏற்கனவே காலாவதி ஆனது', soon: 'சீக்கிரம் காலாவதி ஆகும்', more: (n) => `, மேலும் ${n}` },
  hi: { expired: 'एक्सपायर हो चुके', soon: 'जल्द एक्सपायर होंगे', more: (n) => `, और ${n}` },
};

/**
 * The answer to "enna expire aagudhu": "Already expired: Amul Fresh Paneer 37 packs. Expiring soon:
 * Aavin Milk 5 packs tomorrow." At most `k` names in each part; null when there is nothing.
 */
export function expiringAnswer(items: readonly ExpiringItem[], lang: Language, k = 3): string | null {
  const w = WORDS[lang];
  const h = EXPIRY_HEADS[lang];
  const part = (head: string, rows: readonly ExpiringItem[], when: boolean): string | null => {
    if (rows.length === 0) return null;
    const list = rows.slice(0, k).map((it) => {
      const n = expiringQty(it);
      const qty = n === null ? null : `${num(n)} ${w.unit(it.is_loose ? it.unit : 'pcs', n)}`;
      const tail = !when ? qty : qty === null ? w.when(it.days_left) : w.qtyWhen(qty, it.days_left);
      return [shortName(it.name), tail].filter(Boolean).join(' ');
    });
    return `${head}: ${list.join(', ')}${rows.length > k ? h.more(rows.length - k) : ''}.`;
  };
  return [part(h.expired, items.filter((i) => i.days_left < 0), false), part(h.soon, items.filter((i) => i.days_left >= 0), true)].filter(Boolean).join(' ') || null;
}

/** Symbols a speech voice stumbles on, spelled out. */
export function toSpeech(text: string, lang: Language): string {
  return lang === 'en' ? text.replace(/(\d)×/g, '$1 times') : text;
}

/**
 * Builds the script. Order: greeting, yesterday, out of stock, low stock, waiting orders, expiring,
 * festival. To stay within 70 words the stock lists shrink first (2 names, then 1, then just a
 * count), then the expiring list (3, 2, 1 names, then a count), then the greeting goes. The
 * expiring count and the festival lines are never cut.
 */
export function buildBriefingScript(b: Briefing, lang: Language): BriefingScript {
  const w = WORDS[lang];
  const tail = festivalLines(b, lang);
  const yesterday =
    b.yesterday.bill_count > 0 ? w.yesterday(formatINR(b.yesterday.total_paise), b.yesterday.bill_count) : w.noBills;
  const orders = b.pending_orders > 0 ? w.orders(b.pending_orders) : null;

  const out = (k: number): string | null => {
    if (b.out_of_stock_count <= 0) return null;
    const shown = b.out_of_stock.slice(0, k);
    return shown.length === 0
      ? w.outCount(b.out_of_stock_count)
      : w.out(stockList(w, shown, lang, false), b.out_of_stock_count - shown.length);
  };
  const low = (k: number): string | null => {
    if (b.low_stock_count <= 0) return null;
    const shown = b.low_stock.slice(0, k);
    return shown.length === 0
      ? w.lowCount(b.low_stock_count)
      : w.low(stockList(w, shown, lang, true), b.low_stock_count - shown.length);
  };

  type Attempt = { greet: boolean; out: number; low: number; stock: boolean; yesterday: boolean; exp: number };
  const attempts: Attempt[] = [
    { greet: true, out: 2, low: 2, stock: true, yesterday: true, exp: 3 },
    { greet: true, out: 2, low: 1, stock: true, yesterday: true, exp: 3 },
    { greet: true, out: 1, low: 1, stock: true, yesterday: true, exp: 3 },
    { greet: true, out: 1, low: 0, stock: true, yesterday: true, exp: 3 },
    { greet: true, out: 0, low: 0, stock: true, yesterday: true, exp: 3 },
    { greet: true, out: 0, low: 0, stock: true, yesterday: true, exp: 2 },
    { greet: true, out: 0, low: 0, stock: true, yesterday: true, exp: 1 },
    { greet: false, out: 0, low: 0, stock: true, yesterday: true, exp: 1 },
    { greet: false, out: 0, low: 0, stock: false, yesterday: true, exp: 1 },
    { greet: false, out: 0, low: 0, stock: false, yesterday: true, exp: 0 },
    { greet: false, out: 0, low: 0, stock: false, yesterday: false, exp: 0 },
  ];
  let text = '';
  for (const a of attempts) {
    const parts = [
      a.greet ? w.greet : null,
      a.yesterday ? yesterday : null,
      a.stock ? out(a.out) : null,
      a.stock ? low(a.low) : null,
      a.yesterday ? orders : null,
      expiringLine(b, lang, a.exp),
      ...tail,
    ].filter((p): p is string => !!p);
    text = parts.join(' ');
    if (countWords(text) <= BRIEFING_MAX_WORDS) break;
  }
  return { text, speech: toSpeech(text, lang), words: countWords(text) };
}
