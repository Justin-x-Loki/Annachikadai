// Expiry dates on the Stock screen and in the briefing (round 4, migration 0016). Pure helpers.
// Dates are IST calendar days (YYYY-MM-DD), the same "today" the database uses.

export type ExpiryKind = 'expired' | 'today' | 'soon' | 'later';

export interface ExpiryStatus {
  kind: ExpiryKind;
  /** expires_on - today in days: negative = expired. */
  days: number;
}

/** Days within which an item counts as "expiring" (filter tab, briefing). */
export const EXPIRING_WINDOW_DAYS = 7;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today's calendar date in India, YYYY-MM-DD. */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** True for a real calendar date written YYYY-MM-DD. */
export function isIsoDay(s: string | null | undefined): s is string {
  const m = s ? DAY_RE.exec(s) : null;
  if (!m) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** b - a in whole days. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Status of a date, or null when there is none (or it is malformed). */
export function expiryStatus(expiresOn: string | null | undefined, today: string = istToday()): ExpiryStatus | null {
  if (!isIsoDay(expiresOn)) return null;
  const days = daysBetween(today, expiresOn);
  const kind: ExpiryKind =
    days < 0 ? 'expired' : days === 0 ? 'today' : days <= EXPIRING_WINDOW_DAYS ? 'soon' : 'later';
  return { kind, days };
}

/** In stock and expiring within the window (expired included): the "Expiring" filter. */
export function isExpiring(
  item: { stock: number; expires_on?: string | null },
  today: string = istToday(),
): boolean {
  const s = expiryStatus(item.expires_on, today);
  return item.stock > 0 && !!s && s.kind !== 'later';
}

/** Soonest first; undated last. */
export function byExpiry<T extends { expires_on?: string | null; name: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const ea = a.expires_on ?? '9999-12-31';
    const eb = b.expires_on ?? '9999-12-31';
    return ea === eb ? a.name.localeCompare(b.name) : ea < eb ? -1 : 1;
  });
}

/**
 * Typed date to YYYY-MM-DD. Accepts YYYY-MM-DD and the Indian DD/MM/YYYY, DD-MM-YY, DD/MM.
 * A two-digit year is 20YY; a missing year is this year, or next year when the day has passed.
 * Returns null for anything else.
 */
export function parseDayInput(text: string, today: string = istToday()): string | null {
  const t = text.trim();
  if (!t) return null;
  if (isIsoDay(t)) return t;
  const m = /^(\d{1,2})[/.\- ](\d{1,2})(?:[/.\- ](\d{2}|\d{4}))?$/.exec(t);
  if (!m) return null;
  const dd = Number(m[1]);
  const mm = Number(m[2]);
  const pad = (n: number) => String(n).padStart(2, '0');
  const ty = Number(today.slice(0, 4));
  let yyyy = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : ty;
  let iso = `${yyyy}-${pad(mm)}-${pad(dd)}`;
  if (!m[3] && isIsoDay(iso) && iso < today) {
    yyyy += 1;
    iso = `${yyyy}-${pad(mm)}-${pad(dd)}`;
  }
  return isIsoDay(iso) ? iso : null;
}
