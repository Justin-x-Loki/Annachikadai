// Small i18n layer (round 4). One language at a time, never bilingual double labels.
//
//   t(key, vars?)             string in the current UI language; {name} placeholders filled from vars
//   tn(one, many, n, vars?)   plural pick on n (English needs it; Tamil / Hindi keys may be equal)
//   useT()                    React hook: a t() bound to the current language (re-renders on change)
//   useUiLanguage()           the current language
//   setUiLanguage(lang)       owner layout: this device's choice ?? shop.ui_language ?? shop.languages[0]
//                             customer screens: stored choice ?? the shop's first language
//   getUiLanguage()           for non-React code (voice feedback, toasts in stores)
//   resolveOwnerLanguage(shop) / owner and customer storage helpers below
//
// Keys are typed from the English dictionary: a key missing from Tamil or Hindi fails `tsc`.
import { create } from 'zustand';

import type { Language } from '@shared/contracts/types.ts';

import { en } from './messages.en.ts';
import { hi } from './messages.hi.ts';
import { ta } from './messages.ta.ts';

export type MsgKey = keyof typeof en;
/** A full dictionary: every English key, any string. */
export type Messages = { readonly [K in MsgKey]: string };
export type Vars = Readonly<Record<string, string | number>>;

export const UI_LANGUAGES: readonly Language[] = ['ta', 'hi', 'en'];

export const DICTIONARIES: Readonly<Record<Language, Messages>> = { en, ta, hi };

/** Each language's own name, written in that language (the language buttons). */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  ta: 'தமிழ்',
  hi: 'हिन्दी',
  en: 'English',
};

/** A one-line greeting spoken in each language when its button is tapped (first run, Settings). */
export const LANGUAGE_GREETINGS: Readonly<Record<Language, string>> = {
  ta: 'வணக்கம்! இனி எல்லாம் தமிழில்.',
  hi: 'नमस्ते! अब सब कुछ हिन्दी में।',
  en: 'Hello! Everything will be in English now.',
};

export function format(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

interface I18nState {
  lang: Language;
}

export const useI18n = create<I18nState>(() => ({ lang: 'en' }));

export function getUiLanguage(): Language {
  return useI18n.getState().lang;
}

export function setUiLanguage(lang: Language | null | undefined): void {
  const next = lang && UI_LANGUAGES.includes(lang) ? lang : 'en';
  if (useI18n.getState().lang !== next) useI18n.setState({ lang: next });
}

/** Translate in `lang`, or the current UI language. */
export function t(key: MsgKey, vars?: Vars, lang: Language = getUiLanguage()): string {
  return format(DICTIONARIES[lang][key] ?? en[key], vars);
}

/** One / many pick: `tn('common.item1', 'common.itemN', n)` fills {n} too. */
export function tn(one: MsgKey, many: MsgKey, n: number, vars?: Vars, lang?: Language): string {
  return t(n === 1 ? one : many, { n, ...vars }, lang);
}

export type TFn = ((key: MsgKey, vars?: Vars) => string) & {
  n(one: MsgKey, many: MsgKey, n: number, vars?: Vars): string;
  lang: Language;
};

function bind(lang: Language): TFn {
  const fn = ((key: MsgKey, vars?: Vars) => t(key, vars, lang)) as TFn;
  fn.n = (one, many, n, vars) => tn(one, many, n, vars, lang);
  fn.lang = lang;
  return fn;
}
const BOUND: Record<Language, TFn> = { en: bind('en'), ta: bind('ta'), hi: bind('hi') };

/** React: t() for the current language. Stable per language, so it is safe in deps arrays. */
export function useT(): TFn {
  return BOUND[useI18n((s) => s.lang)];
}

export function useUiLanguage(): Language {
  return useI18n((s) => s.lang);
}

// ---- choices kept on the device ---------------------------------------------------------------

export const OWNER_LANG_KEY = 'annachikadai.owner.lang';
export const CUSTOMER_LANG_KEY = 'annachikadai.customer.lang';

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readLanguage(key: string): Language | null {
  const v = storage()?.getItem(key) ?? null;
  return v && (UI_LANGUAGES as string[]).includes(v) ? (v as Language) : null;
}

// ---- owners: several devices can share one shop account, each with its own language ------------

type ShopLanguages =
  | { ui_language?: Language | null; languages?: readonly Language[] }
  | null
  | undefined;

/** Only set when storage is blocked: the choice then lasts for this visit. */
let ownerChoiceThisVisit: Language | null = null;

/** The language picked on this device (Settings / first run), or null when none was. */
export function loadOwnerLanguageChoice(): Language | null {
  return ownerChoiceThisVisit ?? readLanguage(OWNER_LANG_KEY);
}

export function saveOwnerLanguageChoice(lang: Language): void {
  ownerChoiceThisVisit = null;
  try {
    const s = storage();
    if (s) s.setItem(OWNER_LANG_KEY, lang);
    else ownerChoiceThisVisit = lang;
  } catch {
    ownerChoiceThisVisit = lang;
  }
  setUiLanguage(lang);
}

/** The shop's default: its saved language (0015), else its first language, else English. */
export function resolveShopLanguage(shop: ShopLanguages): Language {
  const pick = shop?.ui_language ?? shop?.languages?.[0] ?? 'en';
  return UI_LANGUAGES.includes(pick) ? pick : 'en';
}

/** The owner's language on this device: the choice made here, else the shop's default. */
export function resolveOwnerLanguage(shop: ShopLanguages): Language {
  return loadOwnerLanguageChoice() ?? resolveShopLanguage(shop);
}

// ---- customers ---------------------------------------------------------------------------------

export function loadCustomerLanguage(): Language | null {
  return readLanguage(CUSTOMER_LANG_KEY);
}

export function saveCustomerLanguage(lang: Language): void {
  try {
    storage()?.setItem(CUSTOMER_LANG_KEY, lang);
  } catch {
    /* storage blocked: the choice lasts for this visit */
  }
  setUiLanguage(lang);
}

/** Customer language: the stored choice, else the shop's first language, else English. */
export function resolveCustomerLanguage(shopLanguages?: readonly Language[] | null): Language {
  return loadCustomerLanguage() ?? shopLanguages?.[0] ?? 'en';
}
