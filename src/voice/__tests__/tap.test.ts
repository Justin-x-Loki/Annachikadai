import { describe, expect, it } from 'vitest';

import { isTap, TAP_MS } from '../tap.ts';

describe('isTap', () => {
  it('a quick press is a tap', () => {
    expect(isTap(1000, 1000 + 120)).toBe(true);
    expect(isTap(1000, 1000 + TAP_MS - 1)).toBe(true);
  });
  it('a press held for TAP_MS or longer is speech, not a tap', () => {
    expect(isTap(1000, 1000 + TAP_MS)).toBe(false);
    expect(isTap(1000, 1000 + 2000)).toBe(false);
  });
  it('no recorded press-down (or a clock going backwards) is never a tap', () => {
    expect(isTap(null, 1000)).toBe(false);
    expect(isTap(1000, 900)).toBe(false);
  });
});
