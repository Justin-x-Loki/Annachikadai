// Distributor mode (0023): display words for supply orders, in the current UI language.
import type { SupplyOrder, SupplyStatus } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { addDaysYmd, istTodayYmd, ymdToDate } from '@/lib/billDay';
import { type MsgKey, t } from '@/lib/i18n';
import { etaDayOffset, istTime } from '@/lib/supply';
import { colors } from '@/ui/theme';

const STATUS_KEY: Record<SupplyStatus, MsgKey> = {
  placed: 'supply.status.placed',
  accepted: 'supply.status.accepted',
  dispatched: 'supply.status.dispatched',
  delivered: 'supply.status.delivered',
  rejected: 'supply.status.rejected',
  cancelled: 'supply.status.cancelled',
};

export const statusLabel = (s: SupplyStatus): string => t(STATUS_KEY[s]);

export const STATUS_STYLE: Record<SupplyStatus, { fg: string; bg: string }> = {
  placed: { fg: colors.warn, bg: colors.warnBg },
  accepted: { fg: colors.primaryDark, bg: colors.primarySoft },
  dispatched: { fg: colors.onMint, bg: colors.mint },
  delivered: { fg: colors.ok, bg: colors.surfaceAlt },
  rejected: { fg: colors.danger, bg: colors.dangerSoft },
  cancelled: { fg: colors.textMuted, bg: colors.surfaceMuted },
};

export function kindLabel(o: Pick<SupplyOrder, 'kind' | 'settle'>): string {
  if (o.kind === 'restock') return t('supply.badgeRestock');
  return o.settle === 'credit' ? t('supply.badgeCredit') : t('supply.badgeSwap');
}

/** "today 6:00 pm", "tomorrow 10:00 am", "Tue 17 Dec, 10:00 am" (IST). */
export function etaWhen(iso: string, locale = 'en-IN', now: Date = new Date()): string {
  const off = etaDayOffset(iso, now);
  const time = istTime(iso);
  if (off === 0) return t('supply.etaToday', { time });
  if (off === 1) return t('supply.etaTomorrow', { time });
  const ymd = istTodayYmd(new Date(iso));
  const date = ymdToDate(ymd).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return t('supply.etaOn', { date, time });
}

export function payModeLabel(mode: SupplyOrder['payment_mode']): string {
  if (mode === 'upi') return t('pay.upi');
  if (mode === 'cash') return t('pay.cash');
  if (mode === 'credit_note') return t('supply.modeCredit');
  return t('supply.unpaid');
}

/** What the shop paid in money (after credit). */
export const cashPaid = (o: SupplyOrder): number => o.total_paise - o.credit_used_paise;

export const money = formatINR;

/** "Mon 16 Dec" for a YYYY-MM-DD. */
export function dayLabel(ymd: string, locale = 'en-IN'): string {
  return ymdToDate(ymd).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export { addDaysYmd, istTodayYmd };
