import { describe, expect, it } from 'vitest';

import { BARCODE_AGREE_DECODER, BARCODE_AGREE_NATIVE, BARCODE_CONFIRM_WINDOW_MS, BARCODE_TTL_MS, BarcodeDebouncer, stillAgreement } from '../barcodeDebounce';

const A = '4006381333931';
const B = '8900000000012';

describe('BarcodeDebouncer', () => {
  it('accepts a code only when read twice in a row', () => {
    const d = new BarcodeDebouncer();
    expect(d.push(A, 0)).toBeNull();
    expect(d.current(0)).toBeNull();
    expect(d.push(A, 200)).toBe(A);
    expect(d.current(200)).toBe(A);
    expect(d.push(A, 400)).toBeNull(); // already accepted: no new acceptance
  });

  it('empty frames do not break the run; another code does', () => {
    const d = new BarcodeDebouncer();
    d.push(A, 0);
    d.push(null, 200);
    expect(d.push(A, 400)).toBe(A);
    const e = new BarcodeDebouncer();
    e.push(A, 0);
    e.push(B, 200);
    expect(e.push(A, 400)).toBeNull();
    expect(e.push(A, 600)).toBe(A);
  });

  it('two reads too far apart do not count', () => {
    const d = new BarcodeDebouncer();
    d.push(A, 0);
    expect(d.push(A, 5000)).toBeNull();
    expect(d.push(A, 5200)).toBe(A);
  });

  it('a different code replaces the accepted one only after its own two reads', () => {
    const d = new BarcodeDebouncer();
    d.push(A, 0);
    d.push(A, 200);
    expect(d.push(B, 400)).toBeNull();
    expect(d.current(400)).toBe(A);
    expect(d.push(B, 600)).toBe(B);
    expect(d.current(600)).toBe(B);
  });

  it('expires when not seen for the TTL; seeing it again keeps it fresh', () => {
    const d = new BarcodeDebouncer();
    d.push(A, 0);
    d.push(A, 200);
    d.push(A, 5000);
    expect(d.current(5000 + BARCODE_TTL_MS)).toBe(A);
    expect(d.current(5001 + BARCODE_TTL_MS)).toBeNull();
    d.reset();
    expect(d.current(5000)).toBeNull();
  });
});

describe('scan-fix: force (typed code / captured still)', () => {
  it('is accepted at once and stays current past the TTL until another code is accepted', () => {
    const d = new BarcodeDebouncer(1000);
    d.force('2001234567893', 0);
    expect(d.current(0)).toBe('2001234567893');
    expect(d.current(60_000)).toBe('2001234567893');
    d.push('8900000000012', 61_000);
    expect(d.current(61_000)).toBe('2001234567893');
    expect(d.push('8900000000012', 61_200)).toBe('8900000000012');
    expect(d.current(70_000)).toBeNull(); // the live code has the normal TTL
    d.force('2001234567893', 0);
    d.reset();
    expect(d.current(0)).toBeNull();
  });
});

describe('scan UX: 3 agreeing frames for the zxing decoders (wrong numbers on noisy frames)', () => {
  // The webcam test: the real code, and two check-digit-valid misreads that were shown / sent.
  const REAL = '6291007901085';
  const WRONG1 = '2291001901085';
  const WRONG2 = '4291261907085';
  const three = () => new BarcodeDebouncer(BARCODE_TTL_MS, BARCODE_AGREE_DECODER);
  const feed = (d: BarcodeDebouncer, codes: (string | null)[], step = 200) => codes.map((c, i) => d.push(c, i * step));

  it('needs the same code in 3 separate frames; 2 are not enough', () => {
    const d = three();
    expect(feed(d, [REAL, REAL])).toEqual([null, null]);
    expect(d.current(400)).toBeNull();
    expect(d.push(REAL, 400)).toBe(REAL);
    expect(d.current(400)).toBe(REAL);
  });

  it('empty frames in between do not break the run', () => {
    const d = three();
    expect(feed(d, [REAL, null, REAL, null, REAL])).toEqual([null, null, null, null, REAL]);
  });

  it('wrong-then-right: a misread first never shows; the right code wins after its own 3 reads', () => {
    const d = three();
    expect(feed(d, [WRONG1, REAL, REAL, REAL])).toEqual([null, null, null, REAL]);
    expect(d.current(600)).toBe(REAL);
  });

  it('two misreads that agree are still not enough before the real code is read', () => {
    const d = three();
    expect(feed(d, [WRONG1, WRONG1, REAL, REAL, REAL])).toEqual([null, null, null, null, REAL]);
  });

  it('alternating codes are never accepted', () => {
    const d = three();
    const out = feed(d, [REAL, WRONG1, REAL, WRONG2, REAL, WRONG1, REAL, WRONG1, REAL, WRONG2]);
    expect(out.every((x) => x === null)).toBe(true);
    expect(d.current(2000)).toBeNull();
  });

  it('a single misread between correct reads resets the count', () => {
    const d = three();
    expect(feed(d, [REAL, REAL, WRONG2, REAL, REAL])).toEqual([null, null, null, null, null]);
    expect(d.current(800)).toBeNull();
    expect(d.push(REAL, 1000)).toBe(REAL);
  });

  it('once accepted, stray misreads never replace it; a different code needs its own 3 reads in a row', () => {
    const d = three();
    feed(d, [REAL, REAL, REAL]);
    expect(d.push(WRONG1, 600)).toBeNull();
    expect(d.push(WRONG1, 800)).toBeNull();
    expect(d.push(REAL, 1000)).toBeNull(); // the accepted code seen again breaks the stray run
    expect(d.push(WRONG1, 1200)).toBeNull();
    expect(d.current(1200)).toBe(REAL);
    expect(d.push(WRONG1, 1400)).toBeNull();
    expect(d.push(WRONG1, 1600)).toBe(WRONG1); // three in a row: another pack really is in view
    expect(d.current(1600)).toBe(WRONG1);
  });

  it('the accepted code still expires by the TTL rule', () => {
    const d = three();
    feed(d, [REAL, REAL, REAL]);
    expect(d.current(400 + BARCODE_TTL_MS)).toBe(REAL);
    expect(d.current(401 + BARCODE_TTL_MS)).toBeNull();
  });

  it('reads too far apart start the count again', () => {
    const d = three();
    d.push(REAL, 0);
    d.push(REAL, 200);
    expect(d.push(REAL, 200 + BARCODE_CONFIRM_WINDOW_MS + 1)).toBeNull();
  });

  it('setAgreement switches the rule (native detector: 2) and drops a half-counted run', () => {
    const d = three();
    d.push(REAL, 0);
    d.setAgreement(BARCODE_AGREE_NATIVE);
    expect(d.agreement).toBe(2);
    expect(d.push(REAL, 200)).toBeNull();
    expect(d.push(REAL, 400)).toBe(REAL);
  });

  it('a forced (typed) code is accepted at once; a live code replaces it only after 3 agreeing reads', () => {
    const d = three();
    d.force(REAL, 0);
    expect(d.current(0)).toBe(REAL);
    d.push(WRONG1, 100);
    d.push(WRONG1, 200);
    expect(d.current(200)).toBe(REAL);
    expect(d.push(WRONG1, 300)).toBe(WRONG1);
  });
});

describe('scan UX: stillAgreement (captured photo, several crops)', () => {
  it('one decode is accepted; agreeing decodes are; disagreeing ones are not', () => {
    expect(stillAgreement([])).toBeNull();
    expect(stillAgreement([null, undefined])).toBeNull();
    expect(stillAgreement(['6291007901085'])).toBe('6291007901085');
    expect(stillAgreement(['6291007901085', null, '6291007901085'])).toBe('6291007901085');
    expect(stillAgreement(['6291007901085', '2291001901085'])).toBeNull();
  });
});
