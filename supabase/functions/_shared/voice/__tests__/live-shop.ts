// The part of the Mylapore shop that the live run of 12 Dec used: same names, packs, rates and public
// aliases as the live catalogue (short ids instead of uuids). Used by live-fixes.test.ts.
import { expect } from 'vitest';

import type { Alias, CatalogueItem, Unit } from '../../contracts/types.ts';
import { VoiceRequestSchema, VoiceResponseSchema } from '../../contracts/voice.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { runPipeline } from '../pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID, type ToolCall } from './fake-backend.ts';

const item = (id: string, name: string, brand: string | null, category: string, pack: number | null, unit: Unit, loose: boolean, price: number): CatalogueItem => ({
  shop_product_id: id, product_id: `p-${id}`, name, brand, category, pack_size: pack, unit, is_loose: loose, price_paise: price, stock: 20, reorder_level: 2,
} as CatalogueItem);

export const liveShop = (): CatalogueItem[] => [
  item('mustard', "Fortune Kachi Ghani Mustard Oil 1 L", "Fortune", "oil", 1, 'l', false, 19000),
  item('coconut200', "Parachute Coconut Oil 200 ml", "Parachute", "oil", 200, 'ml', false, 8800),
  item('goldwinner1', "Gold Winner Sunflower Oil 1 L", "Gold Winner", "oil", 1, 'l', false, 17900),
  item('ricebran', "Fortune Rice Bran Oil 1 L", "Fortune", "oil", 1, 'l', false, 17500),
  item('sugar', "Sugar (loose)", null, "staples", null, 'kg', true, 4400),
  item('idhayam500', "Idhayam Gingelly Oil 500 ml", "Idhayam", "oil", 500, 'ml', false, 25100),
  item('saffola', "Saffola Gold Oil 1 L", "Saffola", "oil", 1, 'l', false, 19500),
  item('groundnut', "Dhara Refined Groundnut Oil 1 L", "Dhara", "oil", 1, 'l', false, 19700),
  item('goldwinner5', "Gold Winner Sunflower Oil 5 L", "Gold Winner", "oil", 5, 'l', false, 83700),
  item('fortune1', "Fortune Sunflower Oil 1 L", "Fortune", "oil", 1, 'l', false, 16700),
  item('fortune5', "Fortune Sunflower Oil 5 L", "Fortune", "oil", 5, 'l', false, 83100),
  item('coconut500', "Parachute Coconut Oil 500 ml", "Parachute", "oil", 500, 'ml', false, 21300),
  item('parle800', "Parle-G Biscuits 800 g", "Parle", "snacks", 800, 'g', false, 7500),
  item('parle130', "Parle-G Biscuits 130 g", "Parle", "snacks", 130, 'g', false, 1000),
  item('monaco', "Parle Monaco 63 g", "Parle", "snacks", 63, 'g', false, 1000),
  item('chanadal', "Chana Dal (loose)", null, "pulses", null, 'kg', true, 9100),
  item('parle56', "Parle-G Biscuits 56 g", "Parle", "snacks", 56, 'g', false, 500),
  item('parle250', "Parle-G Biscuits 250 g", "Parle", "snacks", 250, 'g', false, 2300),
  item('maggi70', "Maggi Masala Noodles 70 g", "Maggi", "snacks", 70, 'g', false, 1400),
  item('surf1000', "Surf Excel Easy Wash 1 kg", "Surf Excel", "detergent", 1, 'kg', false, 11100),
  item('maggi12', "Maggi Masala Noodles 12 Pack 840 g", "Maggi", "snacks", 840, 'g', false, 16700),
  item('maggi4', "Maggi Masala Noodles 4 Pack 280 g", "Maggi", "snacks", 280, 'g', false, 5300),
  item('surf500', "Surf Excel Easy Wash 500 g", "Surf Excel", "detergent", 500, 'g', false, 6000),
  item('surf2000', "Surf Excel Easy Wash 2 kg", "Surf Excel", "detergent", 2, 'kg', false, 21700),
  item('paneer', "Amul Fresh Paneer 200 g", "Amul", "dairy", 200, 'g', false, 8700),
  item('tatatea', "Tata Tea Gold 250 g", "Tata Tea", "beverages", 250, 'g', false, 13400),
  item('lifebuoy', "Lifebuoy Total 10 Soap 100 g", "Lifebuoy", "personal-care", 100, 'g', false, 3100),
  item('colgate', "Colgate Strong Teeth 100 g", "Colgate", "personal-care", 100, 'g', false, 5200),
];

const PHRASES: Record<string, string> = {
  mustard: "kadugu ennai|sarson ka tel|mustard oil|kachi ghani|sarson tel|fortune kachi ghani mustard oil 1 l",
  coconut200: "small coconut oil|parachute small|chinna thengai ennai|parachute coconut oil 200 ml",
  goldwinner1: "gold winner|gold winner oil|gold winner tel|gold winner ennai|gold winner sunflower oil 1 l",
  ricebran: "rice bran tel|rice bran ennai|rice bran oil|fortune rice bran oil 1 l|fortune rice bran oil",
  sugar: "sakkarai|white sugar|loose sugar|sugar|chini|sakare|randu kilo sakare|rendu kilo sakkarai|sakkara|shakkar|do kilo cheeni|sugar kilo|cheeni|sarkarai|paanch kilo chini|sakkarai kilo|ek kilo cheeni|oru kilo sakkarai|sugar loose|sarkkarai|சீனி|चीनी|சர்க்கரை|शक्कर|சக்கரை",
  idhayam500: "til tel|nalla ennai|idhayam|ellu ennai|idhayam oil|idhayam nalla ennai|gingelly oil|til ka tel|sesame oil|idhayam gingelly oil 500 ml",
  saffola: "saffola|saffola tel|saffola ennai|saffola gold|saffola oil|saffola gold oil 1 l",
  groundnut: "groundnut oil|verkadalai ennai|dhara oil|kadalai ennai|peanut oil|moongphali tel|dhara refined groundnut oil 1 l",
  goldwinner5: "gold winner periya ennai|gold winner 5 l|gold winner 5 litre|gold winner sunflower oil 5 l",
  fortune1: "ennai|fortune wala ennai|sunflower oil|fortune wala tel|sunflower ennai|refined tel|refined oil|ek litre tel|fortune|oil|sooriyakanthi ennai|fortune oil|fortune tel|oru litre ennai|cooking oil|fortune ennai|tel|sunflower tel|fortune sunflower oil 1 l|ஃபார்ச்சூன்|ஃபார்ச்சூன் ஆயில்|फॉर्च्यून तेल|फॉर्च्यून|ஃபார்ச்சூன் எண்ணெய்",
  fortune5: "fortune bada tel|paanch litre tel|five litre oil|fortune 5 litre|fortune 5 l oil|fortune periya ennai|anju litre ennai|fortune sunflower oil 5 l",
  coconut500: "coconut oil|nariyal tel|thengai ennai kaal litre|khopra tel|thengai ennai|parachute|parachute oil|parachute coconut oil 500 ml",
  parle800: "bada parle|periya parle|big parle|parle g 800 g|parle g biscuits 800 g",
  parle130: "parle biscuit|parle biscuits|biscuit|parle biscot|parle|biscot|laal parle|parle g|parle biscuit packet|biskut|biscuits|parle g biscuits 130 g|பார்லே ஜி|parleji|parle ji|parlegi|பார்லேஜி|पारले जी",
  monaco: "parle monaco|monaco biscuit|monaco|parle monaco 63 g",
  chanadal: "chana dal|kadalai paruppu|bengal gram dal|channa dal|chana dal loose",
  parle56: "chinna parle|chhota parle g|parle g small|five rupee parle|parle g biscuits 56 g",
  parle250: "medium parle|parle g 250 g|parle g biscuits 250 g",
  maggi70: "maggi packet|maggi noodles|maggi|maggi masala|maggi noodles packet|maggie|noodles|maggi masala noodles 70 g|மேக்கி|மேகி|मैगी",
  surf1000: "thuni powder|surf excel 1 kg|surf powder|kapde dhone ka powder|washing powder|surf excel powder|surf excel|surf powder packet|detergent|surf|surf excel easy wash 1 kg|सर्फ|சர்ப்|சர்ஃப்|சர்ஃப் எக்செல்|सर्फ एक्सेल",
  maggi12: "maggi family pack|maggi 12 pack|maggi bara pack|maggi masala noodles 12 pack 840 g",
  maggi4: "maggi 4 pack|maggi chaar pack|maggi four pack|maggi masala noodles 4 pack 280 g",
  surf500: "surf excel 500|chhota surf|cota surf|chinna surf excel|small surf|chinna surf|chota surf|chhota surf excel|small surf excel|surf excel half kilo|surf excel easy wash 500 g|surf|surf excel|achhota surf|சர்ப்|सर्फ|सर्फ एक्सेल|சர்ஃப்|சின்ன சர்ஃப்|छोटा सर्फ|சர்ஃப் எக்செல்",
  surf2000: "periya surf excel|surf excel 2 kg|big surf|big surf excel|bada surf excel|periya surf|bada surf|surf excel easy wash 2 kg",
  paneer: "paneer packet|paneer|amul paneer|amul fresh paneer 200 g",
  tatatea: "tea thool|chai|tea podi|chai patti|tea|tata tea gold|tea powder|tata tea|tata tea gold 250 g",
  lifebuoy: "lifebuoy|sabun|lifebuoy soap|saabun|sabbu|saabu|soap|lifebuoy sabun|lifebuoy total 10 soap 100 g",
  colgate: "pal paste|colgate paste|dant manjan|colgate|tooth paste|toothpaste|colgate strong teeth 100 g",
};

export const liveAliases = (): Alias[] =>
  Object.entries(PHRASES).flatMap(([id, s]) => s.split('|').map((phrase) => ({ product_id: `p-${id}`, phrase, language: 'mixed', shop_id: null }) as unknown as Alias));

export interface LiveRun {
  ctx?: Record<string, unknown>;
  llm?: () => ToolCall[];
  language?: 'en' | 'ta' | 'hi';
  mode?: 'owner' | 'customer';
  catalogue?: CatalogueItem[];
}

/** One typed sentence at the counter. The model answers nothing unless `llm` says what. */
export async function run(text: string, o: LiveRun = {}) {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: o.catalogue ?? liveShop(), aliases: liveAliases(), role: o.mode ?? 'owner' });
  const fm = fetchMock({ llm: o.llm ?? (() => []) });
  const request = VoiceRequestSchema.parse({
    text, mode: o.mode ?? 'owner', shop_id: SHOP_ID, today: '2026-12-12', language_hint: 'en', ui_language: o.language ?? 'en',
    context: o.mode === 'customer' ? { open_bills: [], ...(o.ctx ?? {}) } : { open_bills: [1], active_bill: 1, ...(o.ctx ?? {}) },
  });
  const r = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
  expect(VoiceResponseSchema.safeParse(r.response).success).toBe(true);
  return { res: r.response, fm, debug: r.debug };
}
