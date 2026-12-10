import { afterEach, describe, expect, it } from 'vitest';

import { en } from '../messages.en.ts';
import {
  DICTIONARIES,
  format,
  getUiLanguage,
  LANGUAGE_GREETINGS,
  resolveCustomerLanguage,
  resolveOwnerLanguage,
  setUiLanguage,
  t,
  tn,
} from '../i18n.ts';

const TAMIL = /[஀-௿]/;
const DEVANAGARI = /[ऀ-ॿ]/;
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

afterEach(() => setUiLanguage('en'));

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

  it('resolves the owner language from the choice, then the shop languages', () => {
    expect(resolveOwnerLanguage({ ui_language: 'hi', languages: ['ta', 'en'] })).toBe('hi');
    expect(resolveOwnerLanguage({ ui_language: null, languages: ['ta', 'en'] })).toBe('ta');
    expect(resolveOwnerLanguage(null)).toBe('en');
  });

  it('resolves the customer language from the shop when nothing is stored', () => {
    expect(resolveCustomerLanguage(['hi', 'en'])).toBe('hi');
    expect(resolveCustomerLanguage(undefined)).toBe('en');
  });
});
