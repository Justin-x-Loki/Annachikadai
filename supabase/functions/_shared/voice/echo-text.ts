// Short spoken echo in the user's language. Owner: "Bill 1, 3 items, ₹412". Customer: the stock answer.
// Tamil and Hindi use native script so the browser's ta-IN / hi-IN voices read them properly.
import type { Intent } from '../contracts/intents.ts';
import type { CatalogueItem, Language, PaymentMode, Unit } from '../contracts/types.ts';
import type { ExpiringItem, StockAnswer, StockCount, VoiceContext, VoiceMode } from '../contracts/voice.ts';
import { formatShortDate } from '../lang/dates.ts';
import { labelOf } from '../lang/match.ts';
import { formatINR, lineAmountPaise } from '../money.ts';
import { sameName } from './alt-rank.ts';

interface Words {
  bill: (n: number) => string;
  items: (n: number) => string;
  closed: string;
  cancelled: string;
  order: (code: string) => string;
  ready: string;
  cart: string;
  added: string;
  empty: string;
  confirm: string;
  in_stock: string;
  few_left: string;
  out_of_stock: string;
  try: string;
  nothing: string;
  /** "Order 4821 pickup" */
  pickup: (code: string) => string;
  /** Payment recorded, per mode. */
  paid: Record<PaymentMode, string>;
  /** Owner stock answer: "Surf Excel 500 g: 12 left". `qty` already carries its unit ("40 kg"). */
  stock_left: (name: string, qty: string) => string;
  stock_none: (name: string) => string;
  /** Head of a stock receipt: "Stock in: 10 x Surf Excel 500 g". */
  received: string;
  briefing_play: string;
  briefing_stop: string;
  /** Round 4. */
  price_set: (name: string, amount: string) => string;
  price_confirm: (name: string, old: string, amount: string) => string;
  /** "Rate ₹50" for the last item when the server does not know its name. */
  price_last: (amount: string) => string;
  expiry: (date: string) => string;
  new_item: (details: string) => string;
  /** Scan to bill: the empty new-item card ("Add a new item for this barcode"). */
  new_item_blank: string;
  is_this: (label: string) => string;
  /** A new-item card whose first alternative is an item of the same name. */
  already: (label: string) => string;
  packets: (n: number) => string;
  screen: Record<'counter' | 'orders' | 'stock' | 'settings' | 'supply', string>;
  expired_head: string;
  expiring_head: string;
  expiring_none: string;
  expiring_check: string;
}

const WORDS: Record<Language, Words> = {
  en: {
    bill: (n) => `Bill ${n}`,
    items: (n) => `${n} ${n === 1 ? 'item' : 'items'}`,
    closed: 'closed',
    cancelled: 'cancelled',
    order: (c) => `Order ${c}`,
    ready: 'ready',
    cart: 'Cart',
    added: 'Added',
    empty: 'empty',
    confirm: 'Please confirm your order',
    in_stock: 'in stock',
    few_left: 'few left',
    out_of_stock: 'out of stock',
    try: 'Try',
    nothing: "Sorry, I didn't catch that",
    pickup: (c) => `Order ${c} pickup`,
    paid: { upi: 'Paid by UPI', cash: 'Paid in cash', credit: 'Credit (unpaid)' },
    stock_left: (name, qty) => `${name}: ${qty} left`,
    stock_none: (name) => `${name}: out of stock`,
    received: 'Stock in',
    briefing_play: "Today's briefing",
    briefing_stop: 'Briefing stopped',
    price_set: (name, amt) => `${name}: rate ${amt}`,
    price_confirm: (name, old, amt) => `Change ${name} from ${old} to ${amt}?`,
    price_last: (amt) => `Rate ${amt}`,
    expiry: (d) => `expiry ${d}`,
    new_item: (d) => `New item: ${d}. Please confirm`,
    new_item_blank: 'New item: say or type its name.',
    is_this: (label) => `Is this ${label}?`,
    already: (label) => `Already in your shop: ${label}. Add stock to it, or confirm to create a new item.`,
    packets: (n) => `${n} ${n === 1 ? 'packet' : 'packets'}`,
    screen: { counter: 'Opening the counter', orders: 'Opening orders', stock: 'Opening stock', settings: 'Opening settings', supply: 'Opening supply' },
    expired_head: 'Already expired',
    expiring_head: 'Expiring soon',
    expiring_none: 'Nothing expires in the next 7 days',
    expiring_check: 'Here is what is expiring soon',
  },
  ta: {
    bill: (n) => `பில் ${n}`,
    items: (n) => `${n} பொருள்`,
    closed: 'முடிந்தது',
    cancelled: 'ரத்து',
    order: (c) => `ஆர்டர் ${c}`,
    ready: 'தயார்',
    cart: 'கார்ட்',
    added: 'சேர்த்தேன்',
    empty: 'காலி',
    confirm: 'ஆர்டரை உறுதிப்படுத்துங்கள்',
    in_stock: 'இருக்கு',
    few_left: 'கொஞ்சம் தான் இருக்கு',
    out_of_stock: 'இல்லை',
    try: 'இது இருக்கு',
    nothing: 'மன்னிக்கவும், புரியவில்லை',
    pickup: (c) => `ஆர்டர் ${c} பிக்கப்`,
    paid: { upi: 'யூபிஐ பணம் வந்தாச்சு', cash: 'கேஷ் வாங்கியாச்சு', credit: 'கடன் (பணம் வரவில்லை)' },
    stock_left: (name, qty) => `${name}: ${qty} இருக்கு`,
    stock_none: (name) => `${name}: ஸ்டாக் இல்லை`,
    received: 'ஸ்டாக் வரவு',
    briefing_play: 'இன்றைய நிலவரம்',
    briefing_stop: 'நிறுத்திட்டேன்',
    price_set: (name, amt) => `${name} விலை ${amt}`,
    price_confirm: (name, old, amt) => `${name} விலையை ${old}-ல இருந்து ${amt}-க்கு மாத்தவா?`,
    price_last: (amt) => `விலை ${amt}`,
    expiry: (d) => `காலாவதி ${d}`,
    new_item: (d) => `புது பொருள்: ${d}. உறுதி செய்யுங்க`,
    new_item_blank: 'புது பொருள்: பெயரைச் சொல்லுங்க, இல்லை டைப் பண்ணுங்க.',
    is_this: (label) => `இது ${label} ஆ?`,
    already: (label) => `ஏற்கனவே உங்க கடையில இருக்கு: ${label}. அதுக்கு ஸ்டாக் சேருங்க, இல்லை புது பொருளா சேர்க்க உறுதி செய்யுங்க.`,
    packets: (n) => `${n} பாக்கெட்`,
    screen: { counter: 'பில் திரை திறக்கிறேன்', orders: 'ஆர்டர்கள் திறக்கிறேன்', stock: 'ஸ்டாக் திறக்கிறேன்', settings: 'செட்டிங்ஸ் திறக்கிறேன்', supply: 'சப்ளை திறக்கிறேன்' },
    expired_head: 'ஏற்கனவே காலாவதி ஆனது',
    expiring_head: 'சீக்கிரம் காலாவதி ஆகுது',
    expiring_none: 'அடுத்த 7 நாளில் எதுவும் காலாவதி ஆகவில்லை',
    expiring_check: 'காலாவதி ஆகும் பொருட்கள் இதோ',
  },
  hi: {
    bill: (n) => `बिल ${n}`,
    items: (n) => `${n} आइटम`,
    closed: 'बंद',
    cancelled: 'रद्द',
    order: (c) => `ऑर्डर ${c}`,
    ready: 'तैयार',
    cart: 'कार्ट',
    added: 'जोड़ दिया',
    empty: 'खाली',
    confirm: 'कृपया ऑर्डर कन्फर्म करें',
    in_stock: 'उपलब्ध है',
    few_left: 'थोड़ा बचा है',
    out_of_stock: 'खत्म है',
    try: 'यह मिलेगा',
    nothing: 'माफ़ कीजिए, समझ नहीं आया',
    pickup: (c) => `ऑर्डर ${c} पिकअप`,
    paid: { upi: 'यूपीआई से भुगतान मिला', cash: 'नकद भुगतान मिला', credit: 'उधार (पैसे बाकी)' },
    stock_left: (name, qty) => `${name}: ${qty} बचा है`,
    stock_none: (name) => `${name}: स्टॉक खत्म है`,
    received: 'स्टॉक आया',
    briefing_play: 'आज का हिसाब',
    briefing_stop: 'रोक दिया',
    price_set: (name, amt) => `${name} का रेट ${amt}`,
    price_confirm: (name, old, amt) => `${name} का रेट ${old} से ${amt} कर दूँ?`,
    price_last: (amt) => `रेट ${amt}`,
    expiry: (d) => `एक्सपायरी ${d}`,
    new_item: (d) => `नया आइटम: ${d}. कन्फर्म कीजिए`,
    new_item_blank: 'नया आइटम: नाम बोलिए या टाइप कीजिए।',
    is_this: (label) => `क्या यह ${label} है?`,
    already: (label) => `आपकी दुकान में पहले से है: ${label}. उसमें स्टॉक जोड़िए, या नया आइटम बनाने के लिए कन्फर्म कीजिए।`,
    packets: (n) => `${n} पैकेट`,
    screen: { counter: 'बिल स्क्रीन खोल रहा हूँ', orders: 'ऑर्डर खोल रहा हूँ', stock: 'स्टॉक खोल रहा हूँ', settings: 'सेटिंग्स खोल रहा हूँ', supply: 'सप्लाई खोल रहा हूँ' },
    expired_head: 'एक्सपायर हो चुके',
    expiring_head: 'जल्द एक्सपायर होंगे',
    expiring_none: 'अगले 7 दिन में कुछ एक्सपायर नहीं हो रहा',
    expiring_check: 'जल्द एक्सपायर होने वाले आइटम ये हैं',
  },
};

/**
 * Clarification questions. These are the ONLY texts a clarification may carry: the LLM never writes
 * the question (round 3 audit §3.4, §4.4).
 *  - which:    the segment had candidates; pick one of the chips.
 *  - repeat:   nothing usable was heard; say it again or pick a common item.
 *  - quantity: the product is known but the number heard cannot be a quantity (e.g. "4821").
 */
/** scan_*: the "Scan item" sheet is open (stock intake only). */
/** scan_which_new / scan_hint: the scan sheet, stock target (the owner may be naming an item the shop
 *  does not have yet). scan_bill_*: the scan sheet opened from the counter (target 'bill'). */
export type ClarifyKind =
  | 'which' | 'repeat' | 'quantity' | 'price' | 'name' | 'scan_qty' | 'scan_big' | 'scan_which' | 'scan_only' | 'scan_one'
  | 'scan_which_new' | 'scan_hint' | 'scan_bill_qty' | 'scan_bill_point' | 'scan_bill_unknown' | 'scan_bill_only'
  | 'scan_linked' | 'scan_stock_bill' | 'voice_expiry' | 'voice_offer'
  | 'supply_qty' | 'supply_big' | 'supply_which' | 'supply_only' | 'supply_one'
  | 'remove_what' | 'remove_which' | 'remove_qty' | 'remove_absent' | 'remove_empty'
  | 'packets' | 'which_pack' | 'which_oil';

const CLARIFY: Record<Language, Record<ClarifyKind, string>> = {
  en: {
    which: 'Which one did you mean?',
    repeat: "Didn't catch that. Say it again, or pick one.",
    quantity: 'How many? Please say the quantity again.',
    price: 'What is the rate? Please say the price again.',
    name: 'Which item is it? Please say the item name.',
    scan_qty: 'How many came in?',
    scan_big: 'That is a big number. Tap the item to confirm, or say the quantity again.',
    scan_which: 'The barcode and what you said do not match. Which one is it?',
    scan_only: 'Scanning stock. Say the item and how many came in, or close the camera to bill.',
    scan_one: 'Say one item at a time, and how many came in.',
    scan_which_new: "Which one is it? If it is not in the list, say 'new item' and its name.",
    scan_hint: "Say the item name and how many came in, or say 'new item'.",
    scan_bill_qty: 'How many?',
    scan_bill_point: 'Point the camera at the barcode.',
    scan_bill_unknown: 'Not in your shop yet. Add it from Stock first.',
    scan_bill_only: 'Scan an item and say how many. Close the camera to close the bill or take payment.',
    scan_linked: 'This barcode is already saved for this item. How many came in?',
    scan_stock_bill: 'This camera is for receiving stock. To add to a bill, open the camera from the bill page.',
    supply_qty: 'How many to order?',
    supply_big: 'That is a big order. Tap the item to confirm, or say the quantity again.',
    supply_which: "Which one is it? Say the item name again if it is not in the list.",
    supply_only: "Say the items to order and how many, then say 'send'.",
    supply_one: 'Say one item at a time, and how many to order.',
    voice_expiry: 'To set an expiry date, say it when stock comes in, or use the Stock screen.',
    voice_offer: 'Discounts, offers and damaged stock are not supported by voice yet. Nothing was added.',
    remove_what: 'Remove what? Say the item name, “last item cancel” or “bill cancel”. Nothing was changed.',
    remove_which: 'Which one should I remove?',
    remove_qty: 'Bill {n} has {qty} × {item}. Tap it to remove the whole line.',
    remove_absent: '{item} is not on Bill {n}. Nothing was removed.',
    remove_empty: 'Bill {n} is empty. Nothing to remove.',
    packets: '{item} is sold per packet. How many packets?',
    which_pack: 'There is no {size} pack of {item}. Which pack?',
    which_oil: 'Which oil?',
  },
  ta: {
    which: 'எது வேணும்?',
    repeat: 'புரியவில்லை. மறுபடி சொல்லுங்க, இல்லை ஒன்றைத் தேர்ந்தெடுங்க.',
    quantity: 'எவ்வளவு வேணும்? அளவை மறுபடி சொல்லுங்க.',
    price: 'விலை என்ன? மறுபடி சொல்லுங்க.',
    name: 'இது எந்த பொருள்? பெயரைச் சொல்லுங்க.',
    scan_qty: 'எத்தனை வந்திருக்கு?',
    scan_big: 'பெரிய எண்ணா இருக்கு. சரின்னா பொருளைத் தொடுங்க, இல்லை அளவை மறுபடி சொல்லுங்க.',
    scan_which: 'பார்கோடும் நீங்க சொன்னதும் ஒத்துப்போகல. எது சரி?',
    scan_only: 'ஸ்டாக் ஸ்கேன் நடக்குது. பொருளும் எத்தனை வந்ததுன்னும் சொல்லுங்க, பில் போட கேமராவை மூடுங்க.',
    scan_one: 'ஒரு நேரத்துல ஒரு பொருள் சொல்லுங்க, எத்தனை வந்ததுன்னும் சொல்லுங்க.',
    scan_which_new: "இதுல எது? லிஸ்ட்ல இல்லைன்னா 'புது ஐட்டம்'னு சொல்லி அதோட பெயரைச் சொல்லுங்க.",
    scan_hint: "பொருளின் பெயரும் எத்தனை வந்ததுன்னும் சொல்லுங்க, இல்லை 'புது ஐட்டம்'னு சொல்லுங்க.",
    scan_bill_qty: 'எத்தனை?',
    scan_bill_point: 'கேமராவை பார்கோடு மேல காட்டுங்க.',
    scan_bill_unknown: 'இது இன்னும் உங்க கடையில இல்லை. முதல்ல ஸ்டாக்ல சேருங்க.',
    scan_bill_only: 'பொருளை ஸ்கேன் பண்ணி எத்தனைன்னு சொல்லுங்க. பில் முடிக்க, பணம் வாங்க கேமராவை மூடுங்க.',
    scan_linked: 'இந்த பார்கோடு ஏற்கனவே இந்த பொருளுக்கு சேமிச்சாச்சு. எத்தனை வந்திருக்கு?',
    scan_stock_bill: 'இந்த கேமரா ஸ்டாக் வரவுக்கு. பில்லில் சேர்க்க, பில் பக்கத்திலிருந்து கேமராவைத் திறங்க.',
    supply_qty: 'எத்தனை வேணும்?',
    supply_big: 'பெரிய ஆர்டரா இருக்கு. சரின்னா பொருளைத் தொடுங்க, இல்லை அளவை மறுபடி சொல்லுங்க.',
    supply_which: 'இதுல எது? லிஸ்ட்ல இல்லைன்னா பெயரை மறுபடி சொல்லுங்க.',
    supply_only: "ஆர்டர் பண்ண வேண்டிய பொருளும் எத்தனைன்னும் சொல்லுங்க, அப்புறம் 'அனுப்பு'ன்னு சொல்லுங்க.",
    supply_one: 'ஒரு நேரத்துல ஒரு பொருள் சொல்லுங்க, எத்தனை வேணும்னும் சொல்லுங்க.',
    voice_expiry: 'காலாவதி தேதியை ஸ்டாக் வரும்போதே சொல்லுங்க, இல்லை ஸ்டாக் திரையில போடுங்க.',
    voice_offer: 'தள்ளுபடி, ஆஃபர், சேதமான ஸ்டாக் இன்னும் குரல் வழியா செய்ய முடியாது. எதுவும் சேர்க்கல.',
    remove_what: 'எதை எடுக்கணும்? பொருளின் பெயர், “last item cancel” இல்லை “bill cancel”னு சொல்லுங்க. எதுவும் மாறல.',
    remove_which: 'எதை எடுக்கணும்?',
    remove_qty: 'பில் {n}-ல {item} {qty} இருக்கு. முழுசா எடுக்க அதைத் தொடுங்க.',
    remove_absent: '{item} பில் {n}-ல இல்லை. எதுவும் எடுக்கல.',
    remove_empty: 'பில் {n} காலியா இருக்கு. எடுக்க எதுவும் இல்லை.',
    packets: '{item} பாக்கெட் கணக்குல தான். எத்தனை பாக்கெட்?',
    which_pack: '{item} {size} பாக்கெட் இல்லை. எந்த பாக்கெட்?',
    which_oil: 'எந்த எண்ணெய்?',
  },
  hi: {
    which: 'कौन सा चाहिए?',
    repeat: 'समझ नहीं आया। फिर से बोलिए, या एक चुनिए।',
    quantity: 'कितना चाहिए? मात्रा फिर से बोलिए।',
    price: 'रेट क्या है? दाम फिर से बोलिए।',
    name: 'यह कौन सा आइटम है? आइटम का नाम बोलिए।',
    scan_qty: 'कितने आए?',
    scan_big: 'यह बड़ी संख्या है। सही है तो आइटम दबाइए, या मात्रा फिर से बोलिए।',
    scan_which: 'बारकोड और आपकी बात मेल नहीं खाते। कौन सा है?',
    scan_only: 'स्टॉक स्कैन चल रहा है। आइटम और कितने आए बोलिए, बिल के लिए कैमरा बंद कीजिए।',
    scan_one: 'एक बार में एक आइटम बोलिए, और कितने आए।',
    scan_which_new: "इनमें से कौन सा है? लिस्ट में नहीं है तो 'नया आइटम' बोलकर उसका नाम बोलिए।",
    scan_hint: "आइटम का नाम और कितने आए बोलिए, या 'नया आइटम' बोलिए।",
    scan_bill_qty: 'कितने?',
    scan_bill_point: 'कैमरा बारकोड की तरफ़ कीजिए।',
    scan_bill_unknown: 'यह अभी आपकी दुकान में नहीं है। पहले स्टॉक से जोड़िए।',
    scan_bill_only: 'आइटम स्कैन करके कितने बोलिए। बिल बंद करने या पैसे लेने के लिए कैमरा बंद कीजिए।',
    scan_linked: 'यह बारकोड पहले से इसी आइटम के लिए सेव है। कितने आए?',
    scan_stock_bill: 'यह कैमरा स्टॉक आने के लिए है। बिल में जोड़ने के लिए बिल पेज से कैमरा खोलिए।',
    supply_qty: 'कितने मँगवाने हैं?',
    supply_big: 'यह बड़ी संख्या है। सही है तो सामान दबाइए, या मात्रा फिर से बोलिए।',
    supply_which: 'इनमें से कौन सा? लिस्ट में नहीं है तो नाम फिर से बोलिए।',
    supply_only: "मँगवाने वाला सामान और कितना, बोलिए, फिर 'भेजो' बोलिए।",
    supply_one: 'एक बार में एक सामान बोलिए, और कितने मँगवाने हैं।',
    voice_expiry: 'एक्सपायरी डेट स्टॉक आते समय बोलिए, या स्टॉक स्क्रीन पर डालिए।',
    voice_offer: 'छूट, ऑफ़र और खराब माल अभी आवाज़ से नहीं होता। कुछ नहीं जोड़ा।',
    remove_what: 'क्या हटाना है? आइटम का नाम, “last item cancel” या “bill cancel” बोलिए। कुछ नहीं बदला।',
    remove_which: 'कौन सा हटाना है?',
    remove_qty: 'बिल {n} में {item} {qty} है। पूरा हटाने के लिए उसे दबाइए।',
    remove_absent: '{item} बिल {n} में नहीं है। कुछ नहीं हटाया।',
    remove_empty: 'बिल {n} खाली है। हटाने को कुछ नहीं।',
    packets: '{item} पैकेट में मिलता है। कितने पैकेट?',
    which_pack: '{item} का {size} वाला पैकेट नहीं है। कौन सा पैकेट?',
    which_oil: 'कौन सा तेल?',
  },
};

/** `vars` fill the {item} / {n} / {qty} of the texts that name an item or a bill. */
export function clarifyText(language: Language, kind: ClarifyKind, vars: Readonly<Record<string, string | number>> = {}): string {
  return CLARIFY[language][kind].replace(/\{(\w+)\}/g, (all, k: string) => (vars[k] === undefined ? all : String(vars[k])));
}

/** Every string a clarification question can be, for tests and for clients that want to map them. */
export const CLARIFY_TEXTS: readonly string[] = Object.values(CLARIFY).flatMap((k) => Object.values(k));

/** "ta-IN" -> "ta"; anything unknown -> null. */
export function languageOf(code: string | null | undefined): Language | null {
  const l = (code ?? '').toLowerCase().slice(0, 2);
  return l === 'ta' || l === 'hi' || l === 'en' ? l : null;
}

type Lines = Map<string, number>;

function billTotal(lines: Lines, byId: ReadonlyMap<string, CatalogueItem>): number {
  let total = 0;
  for (const [id, qty] of lines) {
    const item = byId.get(id);
    if (item) total += lineAmountPaise(qty, item.price_paise);
  }
  return total;
}

function summary(w: Words, no: number | null, lines: Lines, byId: ReadonlyMap<string, CatalogueItem>): string {
  const head = no === null ? w.cart : w.bill(no);
  if (lines.size === 0) return `${head}, ${w.empty}`;
  return `${head}, ${w.items(lines.size)}, ${formatINR(billTotal(lines, byId))}`;
}

export interface EchoInput {
  mode: VoiceMode;
  language: Language;
  intents: readonly Intent[];
  byId: ReadonlyMap<string, CatalogueItem>;
  context: VoiceContext;
  stockAnswers?: readonly StockAnswer[];
  /** Owner mode: exact counts for query_stock. */
  stockCounts?: readonly StockCount[];
  /** Owner query_expiring: the RPC's answer, or null when it could not be read. */
  expiring?: readonly ExpiringItem[] | null;
  /** 'YYYY-MM-DD', for short dates ("15 Dec"). */
  today?: string;
}

/** "12", "2.5", and the unit for loose goods: "40 kg", "3 l". Packs carry no unit word. */
export function formatStockQty(qty: number, unit: Unit): string {
  const n = String(Math.round(qty * 100) / 100);
  return unit === 'pcs' ? n : `${n} ${unit}`;
}

function countLine(w: Words, c: StockCount): string {
  return c.stock > 0 ? w.stock_left(c.name, formatStockQty(c.stock, c.unit)) : w.stock_none(c.name);
}

function stockLine(w: Words, a: StockAnswer): string {
  const base = `${a.name}: ${w[a.stock_band]}, ${formatINR(a.price_paise)}`;
  const sub = a.stock_band === 'out_of_stock' ? a.substitutes[0] : undefined;
  return sub ? `${base}. ${w.try}: ${sub.name}, ${formatINR(sub.price_paise)}` : base;
}

export function buildEcho(input: EchoInput): string {
  const w = WORDS[input.language];
  const { byId, context } = input;
  const parts: { key: string; text: string }[] = [];
  const put = (key: string, text: string): void => {
    const i = parts.findIndex((p) => p.key === key);
    if (i >= 0) parts.splice(i, 1);
    parts.push({ key, text });
  };

  // Simulated bills / cart, seeded from the client's context, so totals include earlier lines.
  const bills = new Map<number, Lines>();
  for (const b of context.bill_lines ?? []) bills.set(b.bill_no, new Map(b.lines.map((l) => [l.shop_product_id, l.qty])));
  const cart: Lines = new Map((context.cart ?? []).map((l) => [l.shop_product_id, l.qty]));
  let active = context.active_bill ?? null;
  const linesOf = (no: number | undefined): { no: number | null; lines: Lines } => {
    if (input.mode === 'customer') return { no: null, lines: cart };
    const n = no ?? active ?? 1;
    if (!bills.has(n)) bills.set(n, new Map());
    return { no: n, lines: bills.get(n) as Lines };
  };

  for (const intent of input.intents) {
    switch (intent.type) {
      case 'switch_bill':
        active = intent.bill_no;
        put(`bill:${intent.bill_no}`, summary(w, intent.bill_no, linesOf(intent.bill_no).lines, byId));
        break;
      case 'add_items': {
        const t = linesOf(intent.bill_no);
        if (t.no !== null && intent.bill_no === undefined && active === null) active = t.no;
        for (const it of intent.items) t.lines.set(it.shop_product_id, (t.lines.get(it.shop_product_id) ?? 0) + it.qty);
        put(`bill:${t.no}`, summary(w, t.no, t.lines, byId));
        break;
      }
      case 'remove_item': {
        const t = linesOf(intent.bill_no);
        const id = intent.target === 'last' ? [...t.lines.keys()].pop() : intent.target;
        if (id) t.lines.delete(id);
        put(`bill:${t.no}`, summary(w, t.no, t.lines, byId));
        break;
      }
      case 'set_qty': {
        const t = linesOf(intent.bill_no);
        t.lines.set(intent.shop_product_id, intent.qty);
        put(`bill:${t.no}`, summary(w, t.no, t.lines, byId));
        break;
      }
      case 'close_bill': {
        const t = linesOf(intent.bill_no);
        // The server only knows lines the client sent in context; without them there is no total to speak.
        put(
          `bill:${t.no}`,
          t.lines.size === 0
            ? `${w.bill(t.no as number)} ${w.closed}`
            : `${w.bill(t.no as number)} ${w.closed}, ${formatINR(billTotal(t.lines, byId))}`,
        );
        break;
      }
      case 'bill_total': {
        const t = linesOf(intent.bill_no);
        put(`bill:${t.no}`, summary(w, t.no, t.lines, byId));
        break;
      }
      case 'cancel_bill':
        put(`bill:${intent.bill_no}`, `${w.bill(intent.bill_no)} ${w.cancelled}`);
        break;
      case 'mark_order_ready':
        put(`order:${intent.order_code}`, `${w.order(intent.order_code)} ${w.ready}`);
        break;
      case 'pickup_order':
        put(`order:${intent.order_code}`, w.pickup(intent.order_code));
        break;
      case 'mark_paid':
        put('paid', w.paid[intent.mode]);
        break;
      case 'query_stock':
        for (const a of input.stockAnswers ?? []) if (intent.shop_product_ids.includes(a.shop_product_id)) put(`stock:${a.shop_product_id}`, stockLine(w, a));
        for (const c of input.stockCounts ?? []) if (intent.shop_product_ids.includes(c.shop_product_id)) put(`stock:${c.shop_product_id}`, countLine(w, c));
        break;
      case 'receive_stock': {
        const lines = intent.items.map((it) => {
          const item = byId.get(it.shop_product_id);
          const unit: Unit = item?.is_loose ? item.unit : 'pcs';
          const name = item ? labelOf(item) : it.shop_product_id;
          const line = unit === 'pcs' ? `${formatStockQty(it.qty, unit)} × ${name}` : `${formatStockQty(it.qty, unit)} ${name}`;
          return it.expiry ? `${line}, ${w.expiry(formatShortDate(it.expiry, input.today))}` : line;
        });
        put(`receive:${intent.items.map((i) => i.shop_product_id).join(',')}`, `${w.received}: ${lines.join(', ')}`);
        break;
      }
      case 'briefing':
        put('briefing', intent.action === 'play' ? w.briefing_play : w.briefing_stop);
        break;
      case 'place_order':
        put('place', `${summary(w, null, cart, byId)}. ${w.confirm}`);
        break;
      case 'ask_clarification':
        put('ask', intent.question);
        break;
      case 'set_price': {
        const item = intent.shop_product_id ? byId.get(intent.shop_product_id) : undefined;
        const amt = formatINR(intent.price_paise);
        const name = item ? labelOf(item) : null;
        const text = name && item ? (intent.needs_confirm ? w.price_confirm(name, formatINR(item.price_paise), amt) : w.price_set(name, amt)) : w.price_last(amt);
        put(`price:${intent.shop_product_id ?? 'last'}`, text);
        break;
      }
      case 'add_product': {
        if (!intent.name) {
          put('new:', w.new_item_blank);
          break;
        }
        // The reply describes the CARD; alternatives are on the card only (new-item reply fix). Two
        // exceptions: an item of the same name already in the shop is said first (confirming would
        // make a duplicate), and a photo read keeps "Is this <near match>?" (the pack may be it).
        const first = intent.alternatives?.[0];
        if (first) {
          const item = byId.get(first.shop_product_id);
          if (sameName(intent.name, item?.name ?? first.label, item?.brand ?? null)) {
            put(`new:${intent.name}`, w.already(first.label));
            break;
          }
          if (intent.source === 'image') {
            put(`new:${intent.name}`, w.is_this(first.label));
            break;
          }
        }
        const size = intent.pack_size ? ` ${intent.pack_size} ${intent.unit === 'l' ? 'L' : (intent.unit ?? '')}`.trimEnd() : '';
        const bits = [`${intent.name}${size}`];
        if (intent.price_paise) bits.push(formatINR(intent.price_paise));
        if (intent.qty) bits.push(intent.is_loose ? `${formatStockQty(intent.qty, intent.unit ?? 'kg')}` : w.packets(intent.qty));
        if (intent.expiry) bits.push(w.expiry(formatShortDate(intent.expiry, input.today)));
        put(`new:${intent.name}`, w.new_item(bits.join(', ')));
        break;
      }
      case 'navigate':
        put('navigate', w.screen[intent.screen]);
        break;
      case 'query_expiring': {
        const list = input.expiring;
        if (list === undefined || list === null) put('expiring', w.expiring_check);
        else if (list.length === 0) put('expiring', w.expiring_none);
        else {
          // What is past its date is never called "soon".
          const say = (head: string, rows: readonly ExpiringItem[]): string[] =>
            rows.length === 0
              ? []
              : [
                  `${head}: ${rows
                    .slice(0, 3)
                    .map((e) => {
                      const loose = e.unit !== undefined && e.unit !== 'pcs';
                      return `${formatStockQty(e.qty, e.unit ?? 'pcs')}${loose ? '' : ' ×'} ${e.name} (${formatShortDate(e.expiry, input.today)})`;
                    })
                    .join(', ')}`,
                ];
          put('expiring', [...say(w.expired_head, list.filter((e) => e.days_left < 0)), ...say(w.expiring_head, list.filter((e) => e.days_left >= 0))].join('. '));
        }
        break;
      }
    }
  }
  return parts.map((p) => p.text).join('. ') || w.nothing;
}
