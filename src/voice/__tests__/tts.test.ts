import { describe, expect, it } from 'vitest';

import { splitSentences } from '../browserTts.ts';

describe('splitSentences', () => {
  it('splits a briefing into sentences without breaking amounts', () => {
    expect(
      splitSentences(
        'Good morning. Yesterday: ₹30,646.75 from 44 bills. Pongal is in 36 days. You have 4 kg.',
      ),
    ).toEqual([
      'Good morning.',
      'Yesterday: ₹30,646.75 from 44 bills.',
      'Pongal is in 36 days.',
      'You have 4 kg.',
    ]);
  });
  it('handles Tamil and Hindi text and a single sentence', () => {
    expect(splitSentences('வணக்கம். இப்போது 4 கிலோ இருக்கு.')).toHaveLength(2);
    expect(splitSentences('नमस्ते. अभी 4 किलो है.')).toHaveLength(2);
    expect(splitSentences('Bill 1, 3 items')).toEqual(['Bill 1, 3 items']);
    expect(splitSentences('  ')).toEqual([]);
  });
});
