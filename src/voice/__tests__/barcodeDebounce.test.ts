import { describe, expect, it } from 'vitest';

import { BARCODE_TTL_MS, BarcodeDebouncer } from '../barcodeDebounce';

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
