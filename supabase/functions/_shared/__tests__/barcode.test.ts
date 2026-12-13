import { describe, expect, it } from 'vitest';

import { expandUpcE, gtinCheckDigit, isValidGtin, normalizeGtin, shortGtin } from '../barcode.ts';

describe('GS1 check digits', () => {
  it('EAN-13: valid and invalid', () => {
    expect(isValidGtin('4006381333931')).toBe(true);
    expect(isValidGtin('4006381333932')).toBe(false);
    expect(isValidGtin('8900000000012')).toBe(true);
    expect(gtinCheckDigit('400638133393')).toBe(1);
  });
  it('EAN-8: valid and invalid', () => {
    expect(isValidGtin('96385074')).toBe(true);
    expect(isValidGtin('96385075')).toBe(false);
  });
  it('UPC-A: valid and invalid', () => {
    expect(isValidGtin('036000291452')).toBe(true);
    expect(isValidGtin('036000291453')).toBe(false);
  });
  it('GTIN-14 is accepted; other lengths, letters and blanks are not', () => {
    expect(isValidGtin('04006381333931')).toBe(true);
    for (const bad of ['', '1234567', '123456789', '40063813339a1', ' 4006381333931', '400638133393100']) expect(isValidGtin(bad)).toBe(false);
  });
});

describe('UPC-E expansion', () => {
  it('expands by the last digit rule and checks the check digit', () => {
    expect(expandUpcE('04252614')).toBe('042100005264');
    expect(expandUpcE('01234565')).toBe('012345000065');
    expect(expandUpcE('01234566')).toBeNull(); // wrong check digit
    expect(expandUpcE('21234565')).toBeNull(); // number system must be 0 or 1
  });
});

describe('normalizeGtin (same canonical form as migration 0019)', () => {
  it('UPC-A, 0-led GTIN-14 and UPC-E all become the 13-digit form', () => {
    expect(normalizeGtin('036000291452')).toBe('0036000291452');
    expect(normalizeGtin('0036000291452')).toBe('0036000291452');
    expect(normalizeGtin('00036000291452')).toBe('0036000291452');
    expect(normalizeGtin('04252614', 'upc_e')).toBe('0042100005264');
  });
  it('EAN-8 stays 8 digits unless the format says UPC-E', () => {
    expect(normalizeGtin('96385074', 'ean_8')).toBe('96385074');
    expect(normalizeGtin('96385074')).toBe('96385074');
    expect(normalizeGtin('96385074', 'upc_e')).toBeNull();
  });
  it('rejects anything that is not a valid code', () => {
    for (const bad of [null, undefined, '', 'abc', '4006381333932', '12345', 'https://x.y/4006381333931']) expect(normalizeGtin(bad)).toBeNull();
    expect(normalizeGtin(' 4006381333931 ')).toBe('4006381333931');
  });
  it('shortGtin keeps the company prefix', () => {
    expect(shortGtin('8901063010710')).toBe('8901063…');
    expect(shortGtin('96385074')).toBe('96385074');
  });
});
