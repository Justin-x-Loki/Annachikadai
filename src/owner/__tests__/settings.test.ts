import { describe, expect, it } from 'vitest';

import { isDemoUpi, isValidUpiVpa } from '../settings.ts';

describe('UPI ID rules', () => {
  it('accepts real-looking UPI IDs', () => {
    for (const v of ['annachi@okaxis', 'shop.mylapore-1@oksbi', '9876543210@ybl', ' me_2@paytm ']) {
      expect(isValidUpiVpa(v), v).toBe(true);
    }
  });
  it('rejects malformed ones', () => {
    for (const v of ['', 'a@okaxis', 'no-at-sign', 'x y@okaxis', 'me@ok1', 'me@o', 'me@@okaxis', `${'a'.repeat(257)}@ok`]) {
      expect(isValidUpiVpa(v), v).toBe(false);
    }
    expect(isValidUpiVpa(`${'a'.repeat(256)}@okaxis`)).toBe(true);
  });
  it('spots the demo IDs', () => {
    expect(isDemoUpi('demo.mylapore@okaxis')).toBe(true);
    expect(isDemoUpi('Demo.x@ok')).toBe(true);
    expect(isDemoUpi('annachi@okaxis')).toBe(false);
    expect(isDemoUpi(null)).toBe(false);
  });
});
