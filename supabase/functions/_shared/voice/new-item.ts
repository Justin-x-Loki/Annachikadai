// Scan sheet, stock target: "new item" said anywhere in the sentence (phone test, scan mode).
//
// The deterministic add_product parser (owner-phrases.ts parseNewProduct) only opens a new item when
// the sentence starts with "pudhu item", and it read the phone-test sentences badly:
//   "Pudhu item Britannia fifty fifty, onnu pathu roopai, add ten."  -> "Britannia roopai", qty 50
//   "Add this as a new item. Each is Britannia fifty fifty, each cost rupees ten, total fifty kaman."
//                                                                     -> "this as ach Britannia ach cost total kaman"
//   "Britannia fifty fifty, a new item." / "No, it's named Britannia fifty fifty, new item." -> not a new item
// and, worse, a global alias ("britannia" -> Good Day) turned a NEW item into a receipt of Good Day
// with a new rate (bug 1, found live).
//
// Now, in scan mode with target 'stock' (pipeline.ts):
//  - `detectNewItem` finds a new-item phrase anywhere ("pudhu item", "naya saman", "new product",
//    "add this as a new", "idhu pudhusu", ...);
//  - nothing but filler left ("Add a new item for this barcode please") -> add_product with an empty
//    name: the app opens the card with the barcode (no model call);
//  - otherwise the text model fills the card through one forced tool call (`extractNewItem`, same
//    OpenRouter path, models and timeout as the counter); every field is checked in code
//    (`checkRead`): ranges, units, rupees -> paise, numbers that were never said are dropped, the
//    expiry goes through dates.ts; the model never supplies an id or a barcode;
//  - the model fails / times out / answers junk -> `parseNewItem`, a deterministic reading that fixes
//    the old parser's worst errors ("fifty fifty" after a name word is the name "50-50", "each / onnu
//    ... rupees" is the rate, "add N" / "total N" / "N packet" is the quantity, no currency word in
//    the name);
//  - the result is ALWAYS one add_product (needs_confirm, source 'voice'), whatever aliases match:
//    look-alike items of the shop are only offered as `alternatives`.
import { z } from 'zod';

import { AddProductIntent, PriceSchema, type Choice, type Intent } from '../contracts/intents.ts';
import type { NewProductDraft } from '../contracts/lang.ts';
import type { NewItemCardValues } from '../contracts/voice.ts';
import { UNITS, type CatalogueItem, type Unit } from '../contracts/types.ts';
import { parseSpokenDate } from '../lang/dates.ts';
import { labelOf, matchSegment, phoneticKey } from '../lang/match.ts';
import { parseChunk } from '../lang/normalise.ts';
import { CURRENCY_WORDS, findExpiryMarker, LOOSE_WORDS, MEASURE_UNITS, MRP_WORDS, PACK_UNITS, PRICE_WORDS, readNumberAt } from '../lang/owner-phrases.ts';
import { rankAlternatives, type AltCandidate } from './alt-rank.ts';
import { callLlm, type GenericTool, type LlmConfig, type LlmResult } from './llm.ts';
import type { ShopLang } from './segments.ts';
import { brandOf, MAX_RECEIVE_QTY, NEAR_MATCH_SCORE } from './validate.ts';

// ---- detection ----------------------------------------------------------------------------------
const NEW_W = 'pudhu|puthu|pudhiya|puthiya|pudiya|pudhia|naya|nayi|naye|new';
const ITEM_W = 'items?|products?|porul|porulu|saaman|saman|samaan|cheez|cheeze';
/** "pudhu item", "naya saman", "new product" ("new stock" is a receipt, not a new item); "idhu
 *  pudhusu"; "add this as (a) new (item)". One alternation, so "as a new item" counts once. */
const NEW_ITEM_RE = new RegExp(
  `\\b(?:as\\s+(?:an?\\s+)?)?(?:${NEW_W})\\s+(?:${ITEM_W})\\b|\\b(?:pudhusu|puthusu|pudhusa|puthusa|pudusu|pudhusaa)\\b|\\bas\\s+(?:an?\\s+)?new\\b`,
  'gi',
);

/** The counter (no scan sheet): only "<new word> <item word>" ("pudhu item", "naya saman", "new
 *  product", "as a new item"). "pudhusa" / "as new" alone are counter chat ("pudhusa bill podu",
 *  "idhu pudhusa?") and "new bill", "naya bill", "new customer", "new stock", "naya maal" never count. */
const NEW_ITEM_STRICT_RE = new RegExp(`\\b(?:as\\s+(?:an?\\s+)?)?(?:${NEW_W})\\s+(?:${ITEM_W})\\b`, 'gi');

/** The sentence asks for a new item (anywhere in it). `rest`: the sentence without that phrase;
 *  `count`: how many new-item phrases (two or more = several new items, see pipeline.ts).
 *  `strict` (the counter): only the "<new word> <item word>" phrases. */
export function detectNewItem(text: string, opts: { strict?: boolean } = {}): { rest: string; count: number } | null {
  const re = opts.strict ? NEW_ITEM_STRICT_RE : NEW_ITEM_RE;
  const count = text.match(re)?.length ?? 0;
  if (count === 0) return null;
  const rest = text.replace(re, ' , ').replace(/\s+/g, ' ').trim();
  return { rest, count };
}

/** Words that never name a new item (scan sheet chatter, verbs, pointing, the barcode). */
const FILLER = new Set([
  'add', 'adding', 'added', 'this', 'it', 'its', 'as', 'a', 'an', 'the', 'is', 'for', 'of', 'to', 'in', 'into', 'with', 'and', 'please', 'pls', 'plz',
  'barcode', 'barcodes', 'bar', 'code', 'can', 'could', 'you', 'scan', 'named', 'called', 'name', 'naam', 'peru', 'peyar', 'no', 'yes', 'ok',
  'okay', 'hello', 'hey', 'sir', 'anna', 'bhai', 'bhaiya', 'idha', 'idhu', 'ithu', 'itha', 'indha', 'intha', 'inda', 'ye', 'yeh', 'yah', 'ise',
  'isko', 'iss', 'is', 'ko', 'ka', 'ki', 'ke', 'ku', 'kku', 'ukku', 'la', 'le', 'mein', 'me', 'hai', 'hain', 'pannu', 'panniko', 'pannikko',
  'pannunga', 'pannikonga', 'karo', 'kar', 'kardo', 'kijiye', 'do', 'podu', 'sethu', 'serthu', 'sethuko', 'serthuko', 'list', 'one', 'item',
  'items', 'product', 'products', 'new', 'pudhu', 'puthu', 'naya', 'nayi', 'now', 'here', 'there', 'that', 'these', 'those', 'so', 'just',
  'also', 'um', 'uh', 'hmm', 'ah', 'aa', 'enna', 'kya', 'wala', 'vala', 'udan', 'oda', 'are', 'was', 'be', 'we', 'have', 'has', 'got', 'came',
  'stock', 'maal', 'vandhu', 'iruku', 'irukku', 'aaya', 'aaye', 'vandhachu', 'vanthachu',
  // reliability fix 5: "add this to the same barcode as in screen", "update pannikko"
  'same', 'screen', 'shown', 'showing', 'on', 'update', 'card', 'form',
]);

const cleanWord = (w: string): string =>
  w
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/^[^a-z0-9ऀ-෿₹]+|[^a-z0-9ऀ-෿]+$/g, '');

/** True when the words left after the new-item phrase say nothing but filler. */
export function onlyFiller(rest: string): boolean {
  return rest
    .split(/[\s,;.!?]+/)
    .map(cleanWord)
    .filter(Boolean)
    .every((w) => FILLER.has(w));
}

// ---- deterministic reading ----------------------------------------------------------------------
const MONEY = new Set([...CURRENCY_WORDS, 'roopai', 'roopay', 'roopaai', 'roopaye', 'rubaai', 'rupaai', 'rupaye', 'roopa', 'rupees', 'rs', 'rupe']);
/** "each ten rupees", "onnu pathu roopai", "per piece 10": what follows is the rate of one piece. */
const RATE_MARK = new Set(['each', 'per', 'cost', 'costs', 'price', 'rate', 'vilai', 'velai', 'daam', 'dam', 'at', 'piece', 'mrp']);
const ONE_WORDS = new Set(['onnu', 'oru', 'ek', 'one', '1']);
/** "add ten", "total fifty", "qty 10": what follows is the quantity received. */
const QTY_MARK = new Set(['add', 'total', 'totally', 'totaly', 'qty', 'quantity', 'motham', 'mottham', 'kul', 'mothama', 'count']);

/**
 * The fallback reading of a new-item sentence (the new-item phrase already removed). Pieces are
 * split on punctuation; the name is the name words of the first piece that has any (a later piece
 * adds its words only when it has no number: "…, kaman" after "total fifty" is noise, not name).
 */
export function parseNewItem(rest: string, today: string): NewProductDraft & { expiry: string | null } {
  const draft: NewProductDraft & { expiry: string | null } = { name: '', pack_size: null, unit: null, is_loose: false, price_paise: null, mrp_paise: null, qty: null, expiry: null };
  const nameWords: string[] = [];
  for (const piece of rest.split(/[,;!?]+|\.(?=\s|$)/)) {
    let words = piece.split(/\s+/).filter(Boolean);
    let cl = words.map(cleanWord).map((w) => (w.startsWith('₹') ? w.slice(1) : w));
    // "₹10" is a rate.
    const rupeeSign = new Set(words.flatMap((w, k) => (/^₹/.test(w.replace(/^[^₹\w]+/, '')) ? [k] : [])));
    const mark = findExpiryMarker(cl);
    if (mark) {
      draft.expiry ??= parseSpokenDate(words.slice(mark.at + mark.len).join(' '), today);
      words = words.slice(0, mark.at);
      cl = cl.slice(0, mark.at);
    }
    const own: string[] = [];
    let numbers = false;
    let pendingMoney: 'price' | 'mrp' | null = null;
    // A currency word already read as the suffix of a number ("5 rupaye") is not the prefix of the
    // next one ("… rupaye 20 packet" is a quantity, not an MRP of ₹20).
    const suffix = new Set<number>();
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
      if (RATE_MARK.has(c) || PRICE_WORDS.has(c)) {
        pendingMoney ??= 'price';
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
        const after = i + n.len;
        const twin = readNumberAt(cl, after);
        // "Britannia fifty fifty": a doubled number right after a name word is part of the name.
        if (twin && twin.value === n.value && own.length > 0 && Number.isInteger(n.value)) {
          own.push(`${n.value}-${n.value}`);
          i = after + twin.len;
          continue;
        }
        // "onnu pathu roopai", "ek ka das rupaye": "one" before another number is "for one".
        if (ONE_WORDS.has(c) && n.len === 1 && (readNumberAt(cl, after) || ((cl[after] === 'ka' || cl[after] === 'ku') && readNumberAt(cl, after + 1)))) {
          pendingMoney ??= 'price';
          i = after + (cl[after] === 'ka' || cl[after] === 'ku' ? 1 : 0);
          continue;
        }
        numbers = true;
        const next = cl[after] ?? '';
        const prev = cl[i - 1] ?? '';
        const money = MONEY.has(next) || (MONEY.has(prev) && !suffix.has(i - 1)) || rupeeSign.has(i) || pendingMoney !== null;
        if (money) {
          const paise = Math.round(n.value * 100);
          if (pendingMoney === 'mrp') draft.mrp_paise = paise;
          else if (draft.price_paise === null) draft.price_paise = paise;
          else draft.mrp_paise ??= paise;
          pendingMoney = null;
          if (MONEY.has(next)) suffix.add(after);
          i = after + (MONEY.has(next) ? 1 : 0);
          continue;
        }
        if (PACK_UNITS.has(next)) {
          draft.qty = n.value;
          i = after + 1;
          continue;
        }
        const mu = MEASURE_UNITS[next];
        if (mu) {
          draft.pack_size = n.value;
          draft.unit = mu;
          i = after + 1;
          continue;
        }
        if (QTY_MARK.has(prev)) draft.qty = n.value;
        else draft.qty ??= n.value;
        i = after;
        continue;
      }
      if (MONEY.has(c) || FILLER.has(c) || QTY_MARK.has(c) || PACK_UNITS.has(c) || (MEASURE_UNITS[c] && c.length > 2)) {
        if (MEASURE_UNITS[c] && c.length > 2 && draft.pack_size === null) draft.unit ??= MEASURE_UNITS[c] as Unit;
        i++;
        continue;
      }
      own.push((words[i] as string).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''));
      i++;
    }
    const kept = own.filter(Boolean);
    if (kept.length && (nameWords.length === 0 || !numbers)) nameWords.push(...kept);
  }
  draft.name = nameWords.join(' ').slice(0, 120);
  if (draft.is_loose) {
    draft.unit = draft.unit === 'l' || draft.unit === 'ml' ? 'l' : 'kg';
    draft.pack_size = null;
  }
  return draft;
}

// ---- the text model ------------------------------------------------------------------------------
export const NEW_ITEM_TOOL: GenericTool = {
  type: 'function',
  function: {
    name: 'report_new_item',
    description: 'Fill the new-item form from what the shop owner said.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'brand', 'pack_size', 'unit', 'rate_rupees', 'mrp_rupees', 'qty', 'is_loose', 'expiry_phrase'],
      properties: {
        name: { type: 'string', description: 'Product name with its variant, as printed on the pack, e.g. "Britannia 50-50 Maska Chaska". "" if no name was said.' },
        brand: { type: ['string', 'null'], description: 'The brand alone, e.g. "Britannia".' },
        pack_size: { type: ['number', 'null'], description: 'Net pack size number if said, e.g. 200 for "200 gram".' },
        unit: { type: ['string', 'null'], enum: [...UNITS, null] },
        rate_rupees: { type: ['number', 'null'], description: 'Selling price of ONE piece in rupees.' },
        mrp_rupees: { type: ['number', 'null'], description: 'MRP in rupees, only if said separately.' },
        qty: { type: ['number', 'null'], description: 'How many pieces / packets arrived now.' },
        is_loose: { type: 'boolean', description: 'True only for goods sold loose by weight.' },
        expiry_phrase: { type: ['string', 'null'], description: 'The expiry words exactly as said, or null.' },
      },
    },
  },
};

export function newItemSystemPrompt(): string {
  return [
    'You fill in the "new item" form for the owner of an Indian kirana (grocery) shop who is adding a product the shop does not stock yet.',
    'The owner said one sentence; speech-to-text wrote it in romanised Tamil, Hindi, English or a mix, often with spelling mistakes. Answer only with the report_new_item tool.',
    '- name: the product name with its variant / flavour as printed on the pack, e.g. "Britannia 50-50 Maska Chaska", "Tiger Glucose". Number words that are part of a product name stay in the name, written as on the pack: "fifty fifty" -> "50-50", "five star" -> "5 Star", "seven up" -> "7 Up", "two minute" -> "2 Minute". Never put a price, a quantity, a currency word, "new item", "add", "this", "barcode" or other filler in the name. "" when no product name was said.',
    '- brand: the brand alone ("Britannia"), or null.',
    '- pack_size + unit: the net pack size only if said ("200 gram" -> 200 and "g"; "1 litre" -> 1 and "l"). Units: g, kg, ml, l, pcs. Else null.',
    '- rate_rupees: the selling price of ONE piece in rupees: "onnu pathu roopai", "each ten rupees", "each cost rupees ten", "pathu rubai", "ek ka das rupaye" -> 10. Else null.',
    '- mrp_rupees: only when the MRP is said separately ("MRP 12"). Else null.',
    '- qty: how many pieces / packets arrived now: "pathu packet" -> 10, "add ten" -> 10, "total fifty" -> 50, "bees aaye" -> 20. A number that is part of the name is never the quantity. Else null.',
    '- is_loose: true only for goods sold loose by weight ("loose", "khula").',
    '- expiry_phrase: the expiry words exactly as said ("expiry March 2027", "best before next month"), or null.',
    'Tamil numbers: onnu 1, rendu 2, moonu 3, naalu 4, anju 5, aaru 6, ezhu 7, ettu 8, onbadhu 9, pathu 10, irupathu 20, aimbathu 50, nooru 100. Hindi: ek, do, teen, chaar, paanch, das 10, bees 20, pachaas 50, sau 100.',
    'Never invent a detail that was not said.',
  ].join('\n');
}

const ReadSchema = z.object({
  name: z.string().max(200),
  brand: z.string().max(200).nullable().optional(),
  pack_size: z.number().nullable().optional(),
  unit: z.string().nullable().optional(),
  rate_rupees: z.number().nullable().optional(),
  mrp_rupees: z.number().nullable().optional(),
  qty: z.number().nullable().optional(),
  is_loose: z.boolean().nullable().optional(),
  expiry_phrase: z.string().max(200).nullable().optional(),
});

/** Every number said in the sentence (compounds too, "twenty five" = 25; "50-50" and "₹10" count). */
export function heardNumbers(text: string): Set<number> {
  const out = new Set<number>();
  const raw = text.toLowerCase();
  for (const m of raw.matchAll(/\d+(?:\.\d+)?/g)) out.add(Number(m[0]));
  const cl = raw.split(/[\s,;.!?-]+/).map(cleanWord).filter(Boolean);
  for (let i = 0; i < cl.length; i++) {
    const n = readNumberAt(cl, i);
    if (!n) continue;
    out.add(n.value);
    const one = readNumberAt([cl[i] as string], 0);
    if (one) out.add(one.value);
  }
  return out;
}

const NAME_JUNK = new Set([...MONEY, ...FILLER].filter((w) => w.length > 1));

/**
 * The model's reading, checked in code. Null = junk (no usable reading at all). Fields that fail a
 * check are dropped (null), never guessed: a number the owner never said, a rate outside ₹1..₹1,00,000,
 * a quantity outside 1..1000, an unknown unit, an expiry dates.ts cannot read.
 */
export function checkRead(
  args: unknown,
  transcript: string,
  today: string,
  opts: { knownName?: string } = {},
): (NewProductDraft & { expiry: string | null; brand: string | null }) | null {
  const p = ReadSchema.safeParse(args);
  if (!p.success) return null;
  const r = p.data;
  const heard = heardNumbers(transcript);
  const said = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && heard.has(v);
  const sayKeys = new Set(phoneticKey(transcript).split(' ').filter(Boolean));
  // The name: no currency / filler words.
  const nameWords = r.name
    .replace(/[^\p{L}\p{N}\s\-'&.]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !NAME_JUNK.has(cleanWord(w)));
  // Every real word of the name must have been said (spelling fixed by sound is fine); digits come
  // from number words ("fifty fifty" -> "50-50").
  // A card being filled (reliability fix 5): the model may repeat the card's own name unsaid.
  const known = opts.knownName ? new Set(phoneticKey(opts.knownName).split(' ').filter(Boolean)) : null;
  const spoken = nameWords.length > 0 && nameWords.every((w) => /\d/.test(w) || w.length < 3 || sayKeys.has(phoneticKey(w)) || (known?.has(phoneticKey(w)) ?? false));
  const name = spoken ? nameWords.join(' ').slice(0, 120) : '';
  if (r.name.trim() && !name) return null; // a name that was never said: the whole reading is suspect
  const unit = r.unit && (UNITS as readonly string[]).includes(r.unit) ? (r.unit as Unit) : null;
  const loose = r.is_loose === true;
  const packOk = !loose && said(r.pack_size) && r.pack_size > 0 && r.pack_size <= 100_000 && unit !== null;
  const money = (v: number | null | undefined): number | null => {
    if (!said(v)) return null;
    const paise = Math.round(v * 100);
    return PriceSchema.safeParse(paise).success ? paise : null;
  };
  const qtyOk = said(r.qty) && r.qty > 0 && r.qty <= MAX_RECEIVE_QTY && (loose || Number.isInteger(r.qty));
  const brandRaw = (r.brand ?? '').trim();
  const brand = brandRaw && brandRaw.length <= 60 && (sayKeys.has(phoneticKey(brandRaw.split(/\s+/)[0] ?? '')) || name.toLowerCase().includes(brandRaw.toLowerCase())) ? brandRaw : null;
  const expiry = r.expiry_phrase ? parseSpokenDate(r.expiry_phrase, today) : null;
  return {
    name,
    brand,
    pack_size: packOk ? (r.pack_size as number) : null,
    unit: loose ? (unit === 'l' || unit === 'ml' ? 'l' : 'kg') : packOk ? unit : null,
    is_loose: loose,
    price_paise: money(r.rate_rupees),
    mrp_paise: money(r.mrp_rupees),
    qty: qtyOk ? (r.qty as number) : null,
    expiry,
  };
}

export interface NewItemOutcome {
  intent: Extract<Intent, { type: 'add_product' }>;
  /** 'empty': nothing but filler; 'llm': the model's reading; 'fallback': the deterministic one. */
  via: 'empty' | 'llm' | 'fallback';
  llm: LlmResult | null;
  llm_ms: number;
  notes: string[];
}

/** Up to 3 items of the shop that look like the new name (offered, never picked), ranked by NAME
 *  (alt-rank.ts): a same-named item first ("britannia 50 50" for "Britannia 50-50"), a bare brand /
 *  alias hit ("britannia" -> Good Day) after real name matches. */
function lookAlikes(name: string, shop: ShopLang): Choice[] {
  if (!name.trim()) return [];
  const toCand = (item: CatalogueItem, score: number): AltCandidate => ({ shop_product_id: item.shop_product_id, label: labelOf(item), name: item.name, brand: item.brand ?? null, score });
  const byId = new Map(shop.catalogue.map((c) => [c.shop_product_id, c]));
  const matched: AltCandidate[] = [];
  for (const c of matchSegment(parseChunk(name), shop.catalogue, shop.aliases, { limit: 5 })) {
    if (c.score < NEAR_MATCH_SCORE) continue;
    const item = byId.get(c.shop_product_id);
    matched.push(item ? { ...toCand(item, c.score), label: c.label } : { shop_product_id: c.shop_product_id, label: c.label, name: c.label, brand: null, score: c.score });
  }
  return rankAlternatives(name, matched, shop.catalogue.map((item) => toCand(item, 0)));
}

function toIntent(d: NewProductDraft & { expiry: string | null; brand?: string | null }, shop: ShopLang & { brands?: readonly string[] }): Extract<Intent, { type: 'add_product' }> {
  const ok = (p: number | null): number | null => (p !== null && PriceSchema.safeParse(p).success ? p : null);
  const qty = d.qty !== null && d.qty > 0 && d.qty <= MAX_RECEIVE_QTY ? d.qty : undefined;
  const near = lookAlikes(d.name, shop);
  const candidate = {
    type: 'add_product' as const,
    name: d.name.slice(0, 120),
    brand: d.brand ?? (d.name ? brandOf(d.name, shop.brands ?? []) : null),
    ...(d.pack_size !== null && d.unit ? { pack_size: d.pack_size } : {}),
    ...(d.unit ? { unit: d.unit } : {}),
    is_loose: d.is_loose,
    price_paise: ok(d.price_paise),
    mrp_paise: ok(d.mrp_paise),
    ...(qty !== undefined ? { qty } : {}),
    expiry: d.expiry,
    needs_confirm: true as const,
    ...(near.length ? { alternatives: near } : {}),
    source: 'voice' as const,
  };
  const parsed = AddProductIntent.safeParse(candidate);
  // Cannot fail for checked values; an empty card is the safe answer if it ever does.
  return parsed.success ? parsed.data : { type: 'add_product', name: '', is_loose: false, needs_confirm: true, source: 'voice' };
}

/** Words around a spoken number that answer a qty / price question ("make it 20 only"). */
const ANSWER_FILLER = new Set(['make', 'only', 'mattum', 'thaan', 'than', 'tha', 'bas', 'sirf', 'about', 'around', 'like', 'came', 'vandhadhu', 'vanthathu', 'aaye', 'hi']);

/**
 * Voice new item: the answer to the card's question ("How many came in?" -> "irupathu packet";
 * "What is the price of one?" -> "pathu rubai" / "ten"; "What is its name?" -> "Tiger biscuit, 20
 * packet"). Returns an add_product with only the fields that were said (the app merges it into the
 * open card), or null when the sentence does not answer a qty / price question (no number): the
 * normal pipeline reads it then.
 */
export async function resolveNewItemAnswer(args: {
  ask: 'name' | 'qty' | 'price';
  transcript: string;
  shop: ShopLang & { brands?: readonly string[] };
  today: string;
  llm: LlmConfig;
}): Promise<NewItemOutcome | null> {
  if (args.ask === 'name') {
    const r = await resolveNewItem({ transcript: args.transcript, rest: args.transcript, shop: args.shop, today: args.today, llm: args.llm });
    return { ...r, notes: ['new item: answer to "what is its name?"', ...r.notes] };
  }
  const d = parseNewItem(args.transcript, args.today);
  // An answer is numbers and filler only ("twenty", "irupathu packet", "make it 20"): "Bill 1 close"
  // or "Parle-G rendu" is a new command, read as usual.
  const words = d.name.split(/\s+/).map(cleanWord).filter(Boolean);
  if (!words.every((w) => FILLER.has(w) || ANSWER_FILLER.has(w))) return null;
  // A bare number answers the question that was asked: "pathu" after "what is the price?" is ₹10.
  if (args.ask === 'price' && d.price_paise === null && d.qty !== null) {
    d.price_paise = Math.round(d.qty * 100);
    d.qty = null;
  }
  if (d.qty === null && d.price_paise === null) return null;
  const draft = { ...d, name: '', brand: null };
  const intent = toIntent(draft, args.shop);
  // toIntent derives nothing from an empty name; never let it carry a brand guess either.
  return { intent: { ...intent, brand: null }, via: 'fallback', llm: null, llm_ms: 0, notes: [`new item: answer to the ${args.ask} question`] };
}

/**
 * The new-item card for a scan-sheet sentence that asked for a new item. Never throws: a model
 * failure falls back to the deterministic reading.
 */
export async function resolveNewItem(args: {
  transcript: string;
  rest: string;
  shop: ShopLang & { brands?: readonly string[] };
  today: string;
  llm: LlmConfig;
}): Promise<NewItemOutcome> {
  const notes: string[] = [];
  if (onlyFiller(args.rest)) {
    notes.push('new item: nothing but filler, empty card');
    return { intent: toIntent(parseNewItem('', args.today), args.shop), via: 'empty', llm: null, llm_ms: 0, notes };
  }
  const t0 = performance.now();
  let llm: LlmResult | null = null;
  let read: ReturnType<typeof checkRead> = null;
  try {
    llm = await callLlm(args.llm, {
      system: newItemSystemPrompt(),
      user: `Owner said: "${args.transcript.replace(/"/g, "'").slice(0, 500)}"`,
      tools: [NEW_ITEM_TOOL],
      toolChoice: { type: 'function', function: { name: NEW_ITEM_TOOL.function.name } },
    });
    const call = llm.malformed ? undefined : llm.calls.find((c) => c.name === NEW_ITEM_TOOL.function.name && c.parsed);
    read = call ? checkRead(call.args, args.transcript, args.today) : null;
    if (!read) notes.push(`new item: model answer unusable (${llm.malformed ? 'malformed' : call ? 'failed checks' : 'no tool call'})`);
  } catch (e) {
    notes.push(`new item: model failed (${e instanceof Error ? e.message.slice(0, 160) : String(e)})`);
  }
  const llm_ms = Math.round(performance.now() - t0);
  if (read) {
    return { intent: toIntent(read, args.shop), via: 'llm', llm, llm_ms, notes };
  }
  const d = parseNewItem(args.rest, args.today);
  notes.push(`new item: deterministic reading "${d.name}"`);
  return { intent: toIntent(d, args.shop), via: 'fallback', llm, llm_ms, notes };
}

// ---- the open card as a voice form (context.new_item.values) ---------------------------------------
/** The card's current values as the app sends them (context.new_item.values). */
export type CardDraft = NewItemCardValues;

export type CardField = 'name' | 'brand' | 'pack' | 'rate' | 'mrp' | 'qty' | 'expiry';

// Confirm / cancel words while a card is open. The app answers them itself (voiceActions.ts yesNo,
// which accepts every word here and more): the server only skips reading them (no model call, no
// product match), so a spoken "seri" comes back fast. Keep these sets a SUBSET of yesNo's.
const CONFIRM_WORDS = new Set(['seri', 'sari', 'sariya', 'ok', 'okay', 'okey', 'confirm', 'confirmed', 'save', 'add', 'haan', 'han', 'haa', 'haanji', 'theek', 'thik', 'yes', 'yeah', 'done', 'podu', 'aama', 'aamaa']);
const CANCEL_WORDS = new Set(['cancel', 'vendaam', 'vendam', 'venda', 'vendaa', 'nahi', 'nahin', 'no', 'rehne', 'close', 'illa', 'illai', 'nope']);
const YN_FILLER = new Set(['pannu', 'pannunga', 'pannidu', 'pannikko', 'hai', 'do', 'it', 'please', 'sir', 'anna', 'bhai', 'karo', 'kar']);

/** 'confirm' / 'cancel' when the whole utterance is only such words (at most 4), else null. */
export function cardAnswer(text: string): 'confirm' | 'cancel' | null {
  const ws = text.toLowerCase().replace(/[.,!?।"'“”]/g, ' ').split(/\s+/).filter(Boolean);
  if (ws.length === 0 || ws.length > 4) return null;
  let yes = 0;
  let no = 0;
  for (const w of ws) {
    if (CONFIRM_WORDS.has(w)) yes++;
    else if (CANCEL_WORDS.has(w)) no++;
    else if (!YN_FILLER.has(w)) return null;
  }
  if (no > 0 && yes === 0) return 'cancel';
  if (yes > 0 && no === 0) return 'confirm';
  return null;
}

/** Question words: "enna expire aagudhu", "kitna", "how many" are questions, never card values. */
const QUESTION_WORDS = new Set(['enna', 'evlo', 'evvalavu', 'yevlo', 'kitna', 'kitne', 'kitni', 'kya', 'how', 'what', 'which', 'when', 'eppo', 'kab', 'yenna']);

/**
 * While a card is open: the sentence says only card values (a pack, a rate, an MRP, a quantity, an
 * expiry) and no name word, no question, no bill ("Hundred grams pack each cost rupees ten rupees,
 * totally ten quantity", "100 g", "ara kilo", "expiry next month"). Such a sentence fills the card;
 * anything else ("Bill 1 close", "Bill 1, oru Parle-G", "Maggi expire aagiduchu") is read as usual.
 */
export function cardValuesOnly(transcript: string, today: string): boolean {
  const all = transcript.split(/[\s,;.!?]+/).map(cleanWord).filter(Boolean);
  if (all.some((w) => QUESTION_WORDS.has(w) || w === 'bill' || w === 'pill')) return false;
  const d = parseNewItem(transcript, today);
  const words = d.name.split(/\s+/).map(cleanWord).filter(Boolean);
  if (!words.every((w) => FILLER.has(w) || ANSWER_FILLER.has(w))) return false;
  return d.pack_size !== null || d.is_loose || d.price_paise !== null || d.mrp_paise !== null || d.qty !== null || d.expiry !== null;
}

export interface CardOutcome extends NewItemOutcome {
  /** What the utterance changed on the card, in card order. */
  changed: CardField[];
}

const sameText = (a: string | null | undefined, b: string | null | undefined): boolean =>
  (a ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === (b ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The utterance fills the open card (context.new_item.values): the same extraction as a new item
 * (text model with code checks, deterministic fallback), seeded with the card; said values overwrite,
 * unsaid values stay, the gtin stays. The fallback never renames a card that has a name (only the
 * model can, with words that were said).
 */
export async function resolveCardUpdate(args: {
  transcript: string;
  draft: CardDraft;
  shop: ShopLang & { brands?: readonly string[] };
  today: string;
  llm: LlmConfig;
}): Promise<CardOutcome> {
  const notes: string[] = [];
  const d = args.draft;
  const known = (d.name ?? '').trim();
  const t0 = performance.now();
  let llm: LlmResult | null = null;
  let read: ReturnType<typeof checkRead> = null;
  const form = [
    `name "${known.replace(/"/g, "'")}"`,
    d.pack_size ? `pack ${d.pack_size} ${d.unit ?? ''}`.trim() : 'pack -',
    d.price_paise ? `rate ${d.price_paise / 100} rupees` : 'rate -',
    d.qty ? `qty ${d.qty}` : 'qty -',
    d.mrp_paise ? `MRP ${d.mrp_paise / 100}` : 'MRP -',
  ].join(', ');
  try {
    llm = await callLlm(args.llm, {
      system: `${newItemSystemPrompt()}\nThe form is ALREADY OPEN for one item and the owner is now saying more values for that SAME item. Fill only what this sentence says; null for everything it does not say. Repeat the form's name only if the owner did not say a different name.`,
      user: `Form now: ${form}\nOwner said: "${args.transcript.replace(/"/g, "'").slice(0, 500)}"`,
      tools: [NEW_ITEM_TOOL],
      toolChoice: { type: 'function', function: { name: NEW_ITEM_TOOL.function.name } },
    });
    const call = llm.malformed ? undefined : llm.calls.find((c) => c.name === NEW_ITEM_TOOL.function.name && c.parsed);
    read = call ? checkRead(call.args, args.transcript, args.today, { knownName: known }) : null;
    if (!read) notes.push(`card: model answer unusable (${llm.malformed ? 'malformed' : call ? 'failed checks' : 'no tool call'})`);
  } catch (e) {
    notes.push(`card: model failed (${e instanceof Error ? e.message.slice(0, 160) : String(e)})`);
  }
  const llm_ms = Math.round(performance.now() - t0);
  const via: 'llm' | 'fallback' = read ? 'llm' : 'fallback';
  if (!read) {
    const f = parseNewItem(args.transcript, args.today);
    read = { ...f, brand: null, name: known ? '' : f.name };
    notes.push(`card: deterministic reading${known ? ' (name kept)' : ''}`);
  }
  const changed: CardField[] = [];
  const out: NewProductDraft & { expiry: string | null; brand: string | null } = {
    name: known,
    brand: d.brand ?? null,
    pack_size: d.pack_size ?? null,
    unit: d.unit ?? null,
    is_loose: d.is_loose === true,
    price_paise: d.price_paise ?? null,
    mrp_paise: d.mrp_paise ?? null,
    qty: d.qty ?? null,
    expiry: d.expiry ?? null,
  };
  if (read.name && !sameText(read.name, known)) {
    out.name = read.name;
    changed.push('name');
  }
  if (read.brand && !sameText(read.brand, out.brand)) {
    out.brand = read.brand;
    changed.push('brand');
  }
  if (read.is_loose && !out.is_loose) {
    out.is_loose = true;
    out.pack_size = null;
    out.unit = read.unit;
    changed.push('pack');
  } else if (read.pack_size !== null && read.unit && (read.pack_size !== out.pack_size || read.unit !== out.unit)) {
    out.pack_size = read.pack_size;
    out.unit = read.unit;
    out.is_loose = false;
    changed.push('pack');
  }
  if (read.price_paise !== null && read.price_paise !== out.price_paise) {
    out.price_paise = read.price_paise;
    changed.push('rate');
  }
  if (read.mrp_paise !== null && read.mrp_paise !== out.mrp_paise) {
    out.mrp_paise = read.mrp_paise;
    changed.push('mrp');
  }
  if (read.qty !== null && read.qty !== out.qty) {
    out.qty = read.qty;
    changed.push('qty');
  }
  if (read.expiry && read.expiry !== out.expiry) {
    out.expiry = read.expiry;
    changed.push('expiry');
  }
  // The card's barcode is put back by the caller (pipeline.ts), checked.
  const intent = toIntent(out, args.shop);
  notes.push(`card: ${changed.length ? `changed ${changed.join(', ')}` : 'nothing changed'}`);
  return { intent, via, llm, llm_ms, notes, changed };
}
