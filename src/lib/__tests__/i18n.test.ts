import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { en } from '../messages.en.ts';
import {
  DICTIONARIES,
  format,
  getUiLanguage,
  LANGUAGE_GREETINGS,
  loadOwnerLanguageChoice,
  OWNER_LANG_KEY,
  resolveCustomerLanguage,
  resolveOwnerLanguage,
  saveCustomerLanguage,
  saveOwnerLanguageChoice,
  setUiLanguage,
  t,
  tn,
} from '../i18n.ts';

const TAMIL = /[஀-௿]/;
const DEVANAGARI = /[ऀ-ॿ]/;
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** A browser's localStorage; stubbing another one is picking up another device. */
function device(entries: [string, string][] = []) {
  const map = new Map(entries);
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}
const use = (d: object) => vi.stubGlobal('localStorage', d);

beforeEach(() => use(device()));
afterEach(() => {
  vi.unstubAllGlobals();
  setUiLanguage('en');
});

describe('i18n', () => {
  it('fills placeholders and leaves unknown ones', () => {
    expect(format('Bill {n} · {total}', { n: 2, total: '₹10' })).toBe('Bill 2 · ₹10');
    expect(format('Hi {who}', {})).toBe('Hi {who}');
  });

  it('translates in the current language and falls back to English for a bad one', () => {
    expect(t('common.billNo', { n: 3 })).toBe('Bill 3');
    setUiLanguage('ta');
    expect(getUiLanguage()).toBe('ta');
    expect(t('common.billNo', { n: 3 })).toBe('பில் 3');
    setUiLanguage('hi');
    expect(t('common.billNo', { n: 3 })).toBe('बिल 3');
    setUiLanguage('fr' as never);
    expect(getUiLanguage()).toBe('en');
  });

  it('picks singular or plural', () => {
    expect(tn('common.item1', 'common.itemN', 1)).toBe('1 item');
    expect(tn('common.item1', 'common.itemN', 4)).toBe('4 items');
  });

  it('has every key in every language with the same placeholders', () => {
    for (const lang of ['ta', 'hi'] as const) {
      const d = DICTIONARIES[lang];
      expect(Object.keys(d).sort()).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en) as (keyof typeof en)[]) {
        expect(placeholders(d[k]), `${lang} ${k}`).toEqual(placeholders(en[k]));
        expect(d[k].trim().length, `${lang} ${k}`).toBeGreaterThan(0);
      }
    }
  });

  it('writes Tamil in Tamil script and Hindi in Devanagari (most strings)', () => {
    const share = (lang: 'ta' | 'hi', re: RegExp) => {
      const vals = Object.values(DICTIONARIES[lang]);
      return vals.filter((v) => re.test(v)).length / vals.length;
    };
    expect(share('ta', TAMIL)).toBeGreaterThan(0.9);
    expect(share('hi', DEVANAGARI)).toBeGreaterThan(0.9);
    expect(TAMIL.test(LANGUAGE_GREETINGS.ta)).toBe(true);
    expect(DEVANAGARI.test(LANGUAGE_GREETINGS.hi)).toBe(true);
  });

  it('owner, no choice on this device: the shop default', () => {
    expect(loadOwnerLanguageChoice()).toBeNull();
    expect(resolveOwnerLanguage({ ui_language: 'hi', languages: ['ta', 'en'] })).toBe('hi');
    expect(resolveOwnerLanguage({ ui_language: null, languages: ['ta', 'en'] })).toBe('ta');
    expect(resolveOwnerLanguage(null)).toBe('en');
    use(device([[OWNER_LANG_KEY, 'fr']])); // not one of ours: ignored
    expect(resolveOwnerLanguage({ ui_language: 'hi', languages: ['ta'] })).toBe('hi');
  });

  it('owner, a choice on this device wins over the shop and switches the UI', () => {
    saveOwnerLanguageChoice('en');
    expect(resolveOwnerLanguage({ ui_language: 'hi', languages: ['ta', 'en'] })).toBe('en');
    saveOwnerLanguageChoice('ta');
    expect(resolveOwnerLanguage({ ui_language: 'hi', languages: ['hi'] })).toBe('ta');
    expect(getUiLanguage()).toBe('ta');
  });

  it('owner, a choice on another device does not change this one', () => {
    const shop = { ui_language: null, languages: ['ta', 'en'] as const };
    const [mine, theirs, fresh] = [device(), device(), device()];
    use(mine);
    saveOwnerLanguageChoice('en');
    use(theirs);
    saveOwnerLanguageChoice('hi');
    expect(resolveOwnerLanguage(shop)).toBe('hi');
    use(mine);
    expect(resolveOwnerLanguage(shop)).toBe('en');
    use(fresh);
    expect(resolveOwnerLanguage(shop)).toBe('ta');
  });

  it('owner and customer choices on one device are separate', () => {
    saveOwnerLanguageChoice('hi');
    saveCustomerLanguage('en');
    expect(resolveOwnerLanguage(null)).toBe('hi');
    expect(resolveCustomerLanguage(['ta'])).toBe('en');
  });

  it('owner, storage blocked: the choice lasts for the visit', () => {
    use({ getItem: () => null, setItem: () => { throw new Error('blocked'); } });
    saveOwnerLanguageChoice('hi');
    expect(resolveOwnerLanguage({ ui_language: null, languages: ['ta'] })).toBe('hi');
    use(device());
    saveOwnerLanguageChoice('en'); // storage works again: nothing left over in memory
    use(device());
    expect(loadOwnerLanguageChoice()).toBeNull();
  });

  it('resolves the customer language from the shop when nothing is stored', () => {
    expect(resolveCustomerLanguage(['hi', 'en'])).toBe('hi');
    expect(resolveCustomerLanguage(undefined)).toBe('en');
  });
});
