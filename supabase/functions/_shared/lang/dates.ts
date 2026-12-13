// Spoken expiry dates (Tamil / Hindi / English, romanised) -> 'YYYY-MM-DD'. Pure, no Date.now():
// "today" is always passed in (the client's local date, or the server's IST date).
//
//   relative: "inniku" / "aaj" / "today"; "naalaikku" / "kal" / "tomorrow"; "naalanniku" / "parso";
//             "anju naal" / "5 din" / "in 5 days"; "2 weeks" / "rendu vaaram" / "agle hafte";
//             "next month" / "adutha maasam" / "3 mahine"
//   absolute: "15 December", "December 15", "15 Dec 2026", "15/12", "15-12-2026", "15.12.26"
//   month only ("best before March", "March 2027") -> the last day of that month.
// A day-month without a year that is already past means next year. Unreadable -> null.
import { NUMBER_WORDS } from './numbers.ts';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, january: 1, janvari: 1, janavari: 1, janury: 1,
  feb: 2, february: 2, febuary: 2, farvari: 2, pebruvari: 2, febravari: 2,
  mar: 3, march: 3, maarch: 3, marchi: 3,
  apr: 4, april: 4, aprail: 4, epril: 4, aprel: 4,
  may: 5, mai: 5, mei: 5,
  jun: 6, june: 6, joon: 6, jún: 6,
  jul: 7, july: 7, julai: 7, joolai: 7,
  aug: 8, august: 8, agast: 8, agust: 8, aagast: 8,
  sep: 9, sept: 9, september: 9, sitambar: 9, setambar: 9, saptambar: 9,
  oct: 10, october: 10, oktobar: 10, aktubar: 10, aktoobar: 10,
  nov: 11, november: 11, navambar: 11, navembar: 11,
  dec: 12, december: 12, disambar: 12, dismbar: 12, disember: 12, tisambar: 12,
};

/** Month spellings that are also the Hindi postposition "mein" ("5 din mai" = in 5 days): a month only
 *  with a day number next to it ("15 mai", "mai 15"). */
const AMBIGUOUS_MONTHS = new Set(['mai', 'mei']);

const TODAY = new Set(['today', 'inniku', 'innaiku', 'innikku', 'indru', 'aaj', 'aj', 'tonight']);
const TOMORROW = new Set(['tomorrow', 'tmrw', 'naalaikku', 'nalaikku', 'naalaiku', 'naalai', 'nalai', 'naaliku', 'kal', 'kall']);
const DAY_AFTER = new Set(['naalanniku', 'naalanaikku', 'nalanniku', 'parso', 'parson', 'parsoon']);
const DAY_WORDS = new Set(['day', 'days', 'naal', 'naalil', 'naalla', 'naalula', 'din', 'dino', 'dinon', 'dinmein']);
const WEEK_WORDS = new Set(['week', 'weeks', 'vaaram', 'varam', 'vaarathula', 'hafte', 'hafta', 'haftey', 'hafton']);
const MONTH_WORDS = new Set(['month', 'months', 'maasam', 'masam', 'maasathula', 'mahina', 'mahine', 'mahino', 'mahinon']);
const YEAR_WORDS = new Set(['year', 'years', 'varusham', 'varsham', 'saal']);
const NEXT = new Set(['next', 'adutha', 'aduttha', 'agle', 'agla', 'agli', 'coming']);

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function parseToday(today: string): { y: number; m: number; d: number } | null {
  if (!DATE_RE.test(today)) return null;
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  return { y, m, d };
}

function fmt(dt: Date): string {
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function addDays(today: string, days: number): string {
  const t = parseToday(today) as { y: number; m: number; d: number };
  return fmt(new Date(Date.UTC(t.y, t.m - 1, t.d + days)));
}

function lastDay(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function addMonths(today: string, months: number): string {
  const t = parseToday(today) as { y: number; m: number; d: number };
  const idx = t.m - 1 + months;
  const y = t.y + Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return `${y}-${pad(m)}-${pad(Math.min(t.d, lastDay(y, m)))}`;
}

function valid(y: number, m: number, d: number): boolean {
  return m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m);
}

/** Absolute day + month (+ year): no year and already past -> next year. */
function dayMonth(today: string, d: number, m: number, y: number | null): string | null {
  const t = parseToday(today) as { y: number; m: number; d: number };
  let year = y === null ? t.y : y < 100 ? 2000 + y : y;
  if (!valid(year, m, d)) return null;
  if (y === null && `${year}-${pad(m)}-${pad(d)}` < today) year++;
  if (!valid(year, m, d)) return null;
  return `${year}-${pad(m)}-${pad(d)}`;
}

function monthOnly(today: string, m: number, y: number | null): string {
  const t = parseToday(today) as { y: number; m: number; d: number };
  let year = y === null ? t.y : y < 100 ? 2000 + y : y;
  if (y === null && m < t.m) year++;
  return `${year}-${pad(m)}-${pad(lastDay(year, m))}`;
}

const clean = (w: string): string => w.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');

function num(w: string | undefined): number | null {
  if (w === undefined) return null;
  const s = w.replace(/(st|nd|rd|th)$/, '');
  if (/^\d+$/.test(s)) return Number(s);
  const v = NUMBER_WORDS[s];
  return v !== undefined && Number.isInteger(v) ? v : null;
}

/**
 * Parse the words that follow an expiry marker. `today` is 'YYYY-MM-DD'. Returns null when nothing
 * date-like was said.
 */
export function parseSpokenDate(text: string, today: string): string | null {
  if (!parseToday(today)) return null;
  const raw = text.toLowerCase();
  // Numeric forms first: 15/12, 15-12-2026, 15.12.26 (day first, as written in India).
  const numeric = /\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b/.exec(raw);
  if (numeric) {
    const r = dayMonth(today, Number(numeric[1]), Number(numeric[2]), numeric[3] ? Number(numeric[3]) : null);
    if (r) return r;
  }
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(raw);
  if (iso && valid(Number(iso[1]), Number(iso[2]), Number(iso[3]))) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const w = raw.split(/\s+/).map(clean).filter(Boolean);
  // "day after tomorrow"
  if (raw.includes('day after tomorrow')) return addDays(today, 2);
  for (let i = 0; i < w.length; i++) {
    const x = w[i] as string;
    if (DAY_AFTER.has(x)) return addDays(today, 2);
  }
  // Month name with a day and / or year around it.
  for (let i = 0; i < w.length; i++) {
    const m = MONTHS[w[i] as string];
    if (m === undefined) continue;
    const before = num(w[i - 1]);
    const after = num(w[i + 1]);
    const yearAfter = (k: number): number | null => {
      const n = num(w[k]);
      return n !== null && (n >= 2000 || (n >= 24 && n <= 99)) ? n : null;
    };
    if (before !== null && before >= 1 && before <= 31) return dayMonth(today, before, m, yearAfter(i + 1));
    if (after !== null && after >= 1 && after <= 31 && yearAfter(i + 1) === null) return dayMonth(today, after, m, yearAfter(i + 2));
    if (AMBIGUOUS_MONTHS.has(w[i] as string)) continue;
    return monthOnly(today, m, yearAfter(i + 1));
  }
  // Relative: N days / weeks / months, "next week".
  for (let i = 0; i < w.length; i++) {
    const x = w[i] as string;
    const n = num(w[i - 1]) ?? (NEXT.has(w[i - 1] ?? '') || w[i - 1] === 'a' || w[i - 1] === 'ek' ? 1 : null);
    if (DAY_WORDS.has(x) && n !== null) return addDays(today, n);
    if (WEEK_WORDS.has(x)) return addDays(today, 7 * (n ?? 1));
    if (MONTH_WORDS.has(x)) return addMonths(today, n ?? 1);
    if (YEAR_WORDS.has(x)) return addMonths(today, 12 * (n ?? 1));
  }
  for (const x of w) {
    if (TOMORROW.has(x)) return addDays(today, 1);
    if (TODAY.has(x)) return today;
  }
  return null;
}

/** Today's date in India (the shops' time zone), for requests that did not send `today`. */
export function indiaToday(now: number = Date.now()): string {
  return fmt(new Date(now + 5.5 * 3600 * 1000));
}

/** "2026-12-15" -> "15 Dec" (or "15 Dec 2027" when not this year). */
export function formatShortDate(iso: string, today?: string): string {
  if (!DATE_RE.test(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1];
  const sameYear = today ? today.slice(0, 4) === String(y) : true;
  return sameYear ? `${d} ${mon}` : `${d} ${mon} ${y}`;
}
