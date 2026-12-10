import { afterEach, describe, expect, it } from 'vitest';

import { setUiLanguage } from '@/lib/i18n.ts';
import { talkTexts } from '@/ui/talkTexts.ts';

import { CLOSE_TIMEOUT_MESSAGE, PAY_TIMEOUT_MESSAGE } from '../closeFlow.ts';
import { localizeError } from '../errors.ts';
import { SLOW_NETWORK_MESSAGE } from '../rpcTimeout.ts';

afterEach(() => setUiLanguage('en'));

describe('TalkButton texts through i18n', () => {
  it('fills every text in every language, and Tamil / Hindi differ from English', () => {
    const en = talkTexts('en');
    for (const lang of ['ta', 'hi'] as const) {
      const x = talkTexts(lang);
      for (const [k, v] of Object.entries(x)) {
        expect(v, `${lang}.${k}`).toBeTruthy();
        if (k !== 'space') expect(v, `${lang}.${k}`).not.toBe(en[k as keyof typeof en]);
      }
    }
    expect(en.hfAsleep).toBe('Asleep — tap to wake');
    expect(en.hfSending).toBe('Sending…');
  });
});

describe('known client errors are shown in the UI language', () => {
  it('maps the timeout constants; database messages pass through', () => {
    setUiLanguage('ta');
    expect(localizeError(SLOW_NETWORK_MESSAGE)).toMatch(/[஀-௿]/);
    expect(localizeError(CLOSE_TIMEOUT_MESSAGE)).toMatch(/[஀-௿]/);
    setUiLanguage('hi');
    expect(localizeError(PAY_TIMEOUT_MESSAGE)).toMatch(/[ऀ-ॿ]/);
    expect(localizeError('only 7 in stock')).toBe('only 7 in stock');
    setUiLanguage('en');
    expect(localizeError(SLOW_NETWORK_MESSAGE)).toBe(SLOW_NETWORK_MESSAGE);
  });
});
