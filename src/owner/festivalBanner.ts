// Festival reminder banner on the counter (finale): the briefing's festival warning without playing
// the briefing. Data: the briefing already loaded by the counter (get_briefing) plus one read of the
// `festivals` table per session for the "Next:" line. "Done" / dismiss flags live on this device
// (localStorage, keyed by shop id). Every failure leaves the banner hidden.
import type { Language } from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { t as tr, type MsgKey, type Vars } from '@/lib/i18n.ts';
import type { Briefing, BriefingFestivalItem } from '@/lib/rpcTypes.ts';
import { isSupabaseConfigured, supabase } from '@/lib/supabase.ts';

import { festivalName, itemName, stockQtyText, upliftText } from './briefing.ts';

export interface FestivalRow {
  name: string;
  name_ta: string | null;
  name_hi: string | null;
  /** YYYY-MM-DD */
  festival_date: string;
}

export interface BannerItem {
  name: string;
  /** "7 kg left" / "None left" */
  left: string;
  /** "3" in "sold about 3× last year" */
  uplift: string;
}

export interface BannerView {
  main: { key: string; head: string; items: BannerItem[]; more: number } | null;
  next: { key: string; text: string } | null;
}

export const festivalKey = (name: string, date: string) => `${name}|${date}`;
const keyDate = (key: string) => key.slice(key.lastIndexOf('|') + 1);

type T = (key: MsgKey, vars?: Vars) => string;

function item(it: BriefingFestivalItem, lang: Language, t: T): BannerItem {
  const raw = itemName(it, lang);
  const name = lang === 'en' ? raw.charAt(0).toUpperCase() + raw.slice(1) : raw;
  return {
    name,
    left: it.stock <= 0 ? t('fest.noneLeft') : t('fest.left', { qty: stockQtyText(it, lang) }),
    uplift: upliftText(it.uplift),
  };
}

/** "14 Apr" in the owner's language. */
export function shortDate(date: string, lang: Language): string {
  try {
    return new Date(`${date}T00:00:00Z`).toLocaleDateString(`${lang}-IN`, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  } catch {
    return date;
  }
}

/**
 * What the banner shows. `main`: the nearest briefing festival not marked Done. `next` (only when
 * there is no main): the earliest table festival from today on that comes after every handled one,
 * unless its own line was dismissed.
 */
export function festivalBannerView(args: {
  briefing: Pick<Briefing, 'festivals'> | null;
  rows: readonly FestivalRow[];
  handled: readonly string[];
  nextDismissed: readonly string[];
  lang: Language;
  today: string;
  t?: T;
}): BannerView {
  const { briefing, rows, handled, nextDismissed, lang, today } = args;
  const t: T = args.t ?? ((k, v) => tr(k, v, lang));
  const f = [...(briefing?.festivals ?? [])]
    .filter((x) => x.days_away >= 0 && !handled.includes(festivalKey(x.name, x.date)))
    .sort((a, b) => a.days_away - b.days_away)[0];
  if (f) {
    const name = festivalName(f, lang);
    const head =
      f.days_away <= 0 ? t('fest.today', { name }) : f.days_away === 1 ? t('fest.tomorrow', { name }) : t('fest.inDays', { name, n: f.days_away });
    const items = f.items.map((x) => item(x, lang, t));
    return { main: { key: festivalKey(f.name, f.date), head, items, more: Math.max(0, items.length - 1) }, next: null };
  }
  const after = handled.map(keyDate).reduce((m, d) => (d > m ? d : m), '');
  const row = [...rows]
    .filter((r) => r.festival_date >= today && r.festival_date > after && !handled.includes(festivalKey(r.name, r.festival_date)))
    .sort((a, b) => a.festival_date.localeCompare(b.festival_date))[0];
  if (!row) return { main: null, next: null };
  const key = festivalKey(row.name, row.festival_date);
  if (nextDismissed.includes(key)) return { main: null, next: null };
  return { main: null, next: { key, text: t('fest.next', { name: festivalName(row, lang), date: shortDate(row.festival_date, lang) }) } };
}

// --- per-device flags and the one table read --------------------------------------------------

export const FEST_HANDLED_KEY = 'annachikadai.festival.handled';
export const FEST_NEXT_KEY = 'annachikadai.festival.nextDismissed';

function readList(key: string): string[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function writeList(key: string, list: string[]): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(list.slice(-20)));
  } catch {
    /* private mode: Done lasts for this session */
  }
}

/** `festivals` is not in the generated types; a narrow view of the query builder is enough. */
interface FestivalQuery {
  select(cols: string): FestivalQuery;
  gte(col: string, v: string): FestivalQuery;
  order(col: string): FestivalQuery;
  limit(n: number): PromiseLike<{ data: FestivalRow[] | null; error: unknown }>;
}

export async function fetchUpcomingFestivals(today: string): Promise<FestivalRow[]> {
  if (!isSupabaseConfigured) return [];
  const from = (supabase as unknown as { from(table: string): FestivalQuery }).from('festivals');
  const { data, error } = await from.select('name, name_ta, name_hi, festival_date').gte('festival_date', today).order('festival_date').limit(10);
  if (error || !data) return [];
  return data;
}

interface FestivalBannerState {
  shopId: string | null;
  rows: FestivalRow[];
  handled: string[];
  nextDismissed: string[];
  load(shopId: string | null, today: string): void;
  done(key: string): void;
  dismissNext(key: string): void;
}

let fetched = false;

export const useFestivalBanner = create<FestivalBannerState>((set, get) => ({
  shopId: null,
  rows: [],
  handled: [],
  nextDismissed: [],
  load(shopId, today) {
    if (shopId !== get().shopId) {
      set({
        shopId,
        handled: shopId ? readList(`${FEST_HANDLED_KEY}:${shopId}`) : [],
        nextDismissed: shopId ? readList(`${FEST_NEXT_KEY}:${shopId}`) : [],
      });
    }
    if (fetched || !shopId) return;
    fetched = true; // once per session, success or not
    fetchUpcomingFestivals(today).then(
      (rows) => set({ rows }),
      () => undefined,
    );
  },
  done(key) {
    const { shopId, handled } = get();
    if (handled.includes(key)) return;
    const next = [...handled, key];
    if (shopId) writeList(`${FEST_HANDLED_KEY}:${shopId}`, next);
    set({ handled: next });
  },
  dismissNext(key) {
    const { shopId, nextDismissed } = get();
    const next = [...nextDismissed, key];
    if (shopId) writeList(`${FEST_NEXT_KEY}:${shopId}`, next);
    set({ nextDismissed: next });
  },
}));

/** Tests: allow another table read. */
export function resetFestivalFetch(): void {
  fetched = false;
}
