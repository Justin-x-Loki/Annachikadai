import { describe, expect, it } from 'vitest';

import {
  addDays,
  byExpiry,
  daysBetween,
  expiryStatus,
  isExpiring,
  isIsoDay,
  istToday,
  parseDayInput,
} from '../expiry.ts';

const today = '2026-12-12';

describe('expiry helpers', () => {
  it('uses the IST calendar day', () => {
    expect(istToday(new Date('2026-12-11T18:29:00Z'))).toBe('2026-12-11');
    expect(istToday(new Date('2026-12-11T18:31:00Z'))).toBe('2026-12-12');
  });

  it('validates days and counts across months', () => {
    expect(isIsoDay('2026-02-29')).toBe(false);
    expect(isIsoDay('2028-02-29')).toBe(true);
    expect(isIsoDay('2026-13-01')).toBe(false);
    expect(isIsoDay(null)).toBe(false);
    expect(daysBetween('2026-12-31', '2027-01-02')).toBe(2);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('classifies expired / today / soon / later', () => {
    expect(expiryStatus('2026-12-11', today)).toEqual({ kind: 'expired', days: -1 });
    expect(expiryStatus('2026-12-12', today)).toEqual({ kind: 'today', days: 0 });
    expect(expiryStatus('2026-12-19', today)).toEqual({ kind: 'soon', days: 7 });
    expect(expiryStatus('2026-12-20', today)).toEqual({ kind: 'later', days: 8 });
    expect(expiryStatus(null, today)).toBeNull();
    expect(expiryStatus('soon', today)).toBeNull();
  });

  it('counts only stocked items within 7 days as expiring', () => {
    expect(isExpiring({ stock: 3, expires_on: '2026-12-10' }, today)).toBe(true);
    expect(isExpiring({ stock: 0, expires_on: '2026-12-13' }, today)).toBe(false);
    expect(isExpiring({ stock: 3, expires_on: '2026-12-25' }, today)).toBe(false);
    expect(isExpiring({ stock: 3, expires_on: null }, today)).toBe(false);
  });

  it('sorts soonest first, undated last', () => {
    const s = byExpiry([
      { name: 'b', expires_on: null },
      { name: 'c', expires_on: '2026-12-14' },
      { name: 'a', expires_on: '2026-12-13' },
    ]);
    expect(s.map((x) => x.name)).toEqual(['a', 'c', 'b']);
  });

  it('parses typed dates', () => {
    expect(parseDayInput('2026-12-20', today)).toBe('2026-12-20');
    expect(parseDayInput('20/12/2026', today)).toBe('2026-12-20');
    expect(parseDayInput('5-1-27', today)).toBe('2027-01-05');
    expect(parseDayInput('20/12', today)).toBe('2026-12-20');
    expect(parseDayInput('1/1', today)).toBe('2027-01-01');
    expect(parseDayInput('31/02/2027', today)).toBeNull();
    expect(parseDayInput('tomorrow', today)).toBeNull();
    expect(parseDayInput('', today)).toBeNull();
  });
});
