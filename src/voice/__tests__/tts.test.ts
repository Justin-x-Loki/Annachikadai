import { describe, expect, it } from 'vitest';

import { pickVoice, splitSentences } from '../tts.web.ts';
import { pickVoiceBy, speechParts } from '../ttsShared.ts';

describe('splitSentences', () => {
  it('splits a briefing into sentences without breaking amounts', () => {
    expect(
      splitSentences('Good morning. Yesterday: ₹30,646.75 from 44 bills. Pongal is in 36 days. You have 4 kg.'),
    ).toEqual(['Good morning.', 'Yesterday: ₹30,646.75 from 44 bills.', 'Pongal is in 36 days.', 'You have 4 kg.']);
  });
  it('handles Tamil and Hindi text and a single sentence', () => {
    expect(splitSentences('வணக்கம். இப்போது 4 கிலோ இருக்கு.')).toHaveLength(2);
    expect(splitSentences('नमस्ते. अभी 4 किलो है.')).toHaveLength(2);
    expect(splitSentences('Bill 1, 3 items')).toEqual(['Bill 1, 3 items']);
    expect(splitSentences('  ')).toEqual([]);
  });
});

describe('voice picking (shared by web and native)', () => {
  const voices = [{ language: 'en-US' }, { language: 'hi_IN' }, { language: 'ta-IN' }];
  it('prefers the exact language, then ta/hi/en-IN, then a prefix match', () => {
    expect(pickVoiceBy(voices, 'ta', (v) => v.language)?.language).toBe('ta-IN');
    expect(pickVoiceBy(voices, 'hi', (v) => v.language)?.language).toBe('hi_IN');
    expect(pickVoiceBy(voices, 'en', (v) => v.language)?.language).toBe('ta-IN');
    expect(pickVoiceBy([{ language: 'en-GB' }], 'en', (v) => v.language)?.language).toBe('en-GB');
    expect(pickVoiceBy([], 'ta', (v: { language: string }) => v.language)).toBeNull();
  });
  it('web pickVoice reads SpeechSynthesisVoice.lang the same way', () => {
    const web = voices.map((v) => ({ lang: v.language }) as SpeechSynthesisVoice);
    expect(pickVoice(web, 'hi')?.lang).toBe('hi_IN');
  });
});

describe('speechParts (native)', () => {
  it('keeps short text whole and splits long text into sentences', () => {
    expect(speechParts('Bill 1, 3 items', 4000)).toEqual(['Bill 1, 3 items']);
    const long = 'Good morning. '.repeat(12).trim();
    expect(speechParts(long, 4000)).toHaveLength(12);
  });
  it('hard-cuts a sentence longer than the engine limit', () => {
    expect(speechParts('a'.repeat(250), 100).map((p) => p.length)).toEqual([100, 100, 50]);
  });
});
