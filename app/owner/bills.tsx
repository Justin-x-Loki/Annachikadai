// Owner Bills tab: every closed bill of one day (today by default) with its running bill number,
// every item and the payment mode, plus the day's total sales. The date slicer steps a day at a
// time, jumps to today / yesterday, or opens a month calendar.
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';

import type { Language, Unit } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import {
  addDaysYmd,
  billRef,
  daySummary,
  istTodayYmd,
  payBucket,
  type DayBill,
  type PayBucket,
  ymdToDate,
} from '@/lib/billDay';
import { type TFn, useT, useUiLanguage } from '@/lib/i18n';
import { purchaseSummary } from '@/lib/supply';
import { unitLabel } from '@/lib/lineQty';
import { useBills } from '@/owner/billsStore';
import { DatePicker } from '@/owner/DatePicker';
import { DeleteBillConfirm, EditBillSheet } from '@/owner/EditBillSheet';
import { usePurchases } from '@/owner/purchasesStore';
import { paymentLabel } from '@/owner/todayStore';
import { Segmented, SupplyOrderCard } from '@/supply/ui';
import { useSession } from '@/session';
import {
  BigButton,
  colors,
  DESKTOP_MIN_WIDTH,
  EmptyState,
  fonts,
  fontSize,
  Icon,
  MoneyText,
  Pill,
  PressableScale,
  radius,
  shadow,
  space,
  ms,
} from '@/ui';

const LOCALE: Record<Language, string> = { en: 'en-IN', hi: 'hi-IN', ta: 'ta-IN' };

const MODE_STYLE: Record<PayBucket, { fg: string; bg: string }> = {
  cash: { fg: colors.onMint, bg: colors.mint },
  upi: { fg: colors.primaryDark, bg: colors.primarySoft },
  credit: { fg: colors.warn, bg: colors.warnBg },
  unpaid: { fg: colors.danger, bg: colors.dangerSoft },
};
const MODES: PayBucket[] = ['cash', 'upi', 'credit', 'unpaid'];

function fmtQty(q: number): string {
  return String(Math.round(q * 1000) / 1000);
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

export default function BillsScreen() {
  const t = useT();
  const lang = useUiLanguage();
  const locale = LOCALE[lang] ?? 'en-IN';
  const shopId = useSession((s) => s.shop?.id ?? null);
  const { width } = useWindowDimensions();
  const desktop = width >= DESKTOP_MIN_WIDTH;

  const day = useBills((s) => s.day);
  const bills = useBills((s) => s.bills);
  const loadedDay = useBills((s) => s.loadedDay);
  const loading = useBills((s) => s.loading);
  const error = useBills((s) => s.error);
  const setDay = useBills((s) => s.setDay);

  // "Today" moves at midnight: re-read it whenever the tab comes into view.
  const [today, setToday] = useState(istTodayYmd);
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<DayBill | null>(null);
  const [deleting, setDeleting] = useState<DayBill | null>(null);
  // Distributor mode (0023): Sales (closed bills) or Purchases (paid supply orders).
  const [view, setView] = useState<'sales' | 'purchases'>('sales');
  const purchases = usePurchases();

  useFocusEffect(
    useCallback(() => {
      setToday(istTodayYmd());
      void useBills.getState().load(shopId);
    }, [shopId]),
  );
  // Purchases: on focus (a payment may have been made on the Supply tab) and on a new day / view.
  useFocusEffect(
    useCallback(() => {
      if (view === 'purchases') void usePurchases.getState().load(shopId, day);
    }, [view, day, shopId]),
  );
  useEffect(() => {
    if (day > today) setDay(today);
  }, [day, today, setDay]);

  const shown = loadedDay === day ? bills : [];
  const summary = daySummary(shown);
  const yesterday = addDaysYmd(today, -1);
  const dateLabel = ymdToDate(day).toLocaleDateString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

  const viewSwitch = (
    <Segmented
      options={[
        { key: 'sales', label: t('bills.viewSales') },
        { key: 'purchases', label: t('bills.viewPurchases') },
      ]}
      value={view}
      onChange={(k) => setView(k)}
      testID="bills-view"
    />
  );

  const slicer = (
    <View style={styles.slicer} testID="bills-slicer">
      <View style={styles.stepper}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('bills.prevDay')}
          onPress={() => setDay(addDaysYmd(day, -1))}
          style={styles.stepBtn}
          testID="bills-prev-day"
        >
          <Icon name="chevronLeft" size={26} color={colors.primaryDark} strokeWidth={2.75} />
        </PressableScale>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={`${t('bills.pickDate')}: ${dateLabel}`}
          onPress={() => setPicking(true)}
          style={styles.dateBtn}
          to={0.98}
          testID="bills-date"
        >
          <Icon name="calendar" size={22} color={colors.primaryDark} strokeWidth={2.5} />
          <Text style={styles.dateText} numberOfLines={1}>
            {dateLabel}
          </Text>
        </PressableScale>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('bills.nextDay')}
          accessibilityState={{ disabled: day >= today }}
          disabled={day >= today}
          onPress={() => setDay(addDaysYmd(day, 1))}
          style={[styles.stepBtn, day >= today && styles.off]}
          testID="bills-next-day"
        >
          <Icon name="chevronRight" size={26} color={colors.primaryDark} strokeWidth={2.75} />
        </PressableScale>
      </View>
      <View style={styles.quick}>
        {(
          [
            [today, t('bills.today'), 'bills-today'],
            [yesterday, t('bills.yesterday'), 'bills-yesterday'],
          ] as const
        ).map(([d, label, id]) => {
          const on = d === day;
          return (
            <PressableScale
              key={id}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              onPress={() => setDay(d)}
              style={[styles.chip, on && styles.chipOn]}
              testID={id}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
            </PressableScale>
          );
        })}
      </View>
    </View>
  );

  const summaryCard = (
    <View style={[styles.card, shadow.sm]} testID="bills-summary">
      <Text style={styles.label}>{t('bills.totalSales')}</Text>
      <MoneyText paise={summary.totalPaise} total style={styles.total} />
      <Text style={styles.muted}>
        {t.n('bills.count1', 'bills.countN', summary.count)} · {dateLabel}
      </Text>
      <View style={styles.modes}>
        {MODES.map((m) => {
          const v = summary.byMode[m];
          return (
            <View
              key={m}
              style={[styles.modeTile, { backgroundColor: MODE_STYLE[m].bg }]}
              testID={`bills-mode-${m}`}
            >
              <Text style={[styles.modeName, { color: MODE_STYLE[m].fg }]}>
                {paymentLabel(m === 'unpaid' ? null : m)}
              </Text>
              <Text style={[styles.modeAmount, { color: MODE_STYLE[m].fg }]}>
                {formatINR(v.totalPaise)}
              </Text>
              <Text style={[styles.modeCount, { color: MODE_STYLE[m].fg }]}>
                {t.n('bills.count1', 'bills.countN', v.count)}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );

  const pSum = purchaseSummary(purchases.paid, purchases.credits);
  const purchaseCard = (
    <View style={[styles.card, shadow.sm]} testID="purchases-summary">
      <Text style={styles.label}>{t('purchases.total')}</Text>
      <MoneyText paise={pSum.paidPaise} total style={styles.total} />
      <Text style={styles.muted}>
        {t.n('purchases.count1', 'purchases.countN', pSum.count)} · {dateLabel}
      </Text>
      <View style={styles.modes}>
        {(['cash', 'upi'] as const).map((m) => (
          <View key={m} style={[styles.modeTile, { backgroundColor: MODE_STYLE[m].bg }]} testID={`purchases-mode-${m}`}>
            <Text style={[styles.modeName, { color: MODE_STYLE[m].fg }]}>{paymentLabel(m)}</Text>
            <Text style={[styles.modeAmount, { color: MODE_STYLE[m].fg }]}>{formatINR(pSum.byMode[m])}</Text>
          </View>
        ))}
        <View style={[styles.modeTile, { backgroundColor: colors.mint }]}>
          <Text style={[styles.modeName, { color: colors.onMint }]}>{t('purchases.creditReceived')}</Text>
          <Text style={[styles.modeAmount, { color: colors.onMint }]}>{formatINR(pSum.creditReceivedPaise)}</Text>
        </View>
      </View>
      {pSum.creditUsedPaise > 0 ? (
        <Text style={styles.muted}>{t('purchases.creditUsed', { amount: formatINR(pSum.creditUsedPaise) })}</Text>
      ) : null}
      {purchases.duePaise > 0 ? (
        <Text style={styles.errorText} testID="purchases-due">
          {t('purchases.due', { amount: formatINR(purchases.duePaise) })}
        </Text>
      ) : null}
    </View>
  );

  let purchaseList;
  if (purchases.loadedDay !== day && !purchases.error) {
    purchaseList = (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  } else if (purchases.error && purchases.loadedDay !== day) {
    purchaseList = (
      <View style={[styles.card, shadow.sm]}>
        <Text style={styles.errorText}>{t('supply.loadFailed', { error: purchases.error })}</Text>
        <BigButton label={t('bills.retry')} variant="secondary" size="compact" onPress={() => void usePurchases.getState().load(shopId, day)} />
      </View>
    );
  } else if (purchases.paid.length + purchases.credits.length === 0) {
    purchaseList = <EmptyState icon="truck" title={t('purchases.none')} hint={t('purchases.noneHint')} />;
  } else {
    purchaseList = (
      <View style={styles.list} testID="purchases-list">
        {purchases.paid.map((o) => (
          <SupplyOrderCard key={o.id} order={o} testID={`purchase-${o.order_ref}`} />
        ))}
        {purchases.credits.map((o) => (
          <SupplyOrderCard key={o.id} order={o} who={t('purchases.creditCard')} testID={`purchase-credit-${o.order_ref}`} />
        ))}
      </View>
    );
  }

  let list;
  if (loadedDay !== day && !error) {
    list = (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
        <Text style={styles.muted}>{t('common.loading')}</Text>
      </View>
    );
  } else if (error && loadedDay !== day) {
    list = (
      <View style={[styles.card, shadow.sm]} testID="bills-error">
        <Text style={styles.errorText}>{t('bills.loadFailed', { error })}</Text>
        <BigButton
          label={t('bills.retry')}
          variant="secondary"
          size="compact"
          onPress={() => void useBills.getState().load(shopId)}
        />
      </View>
    );
  } else if (shown.length === 0) {
    list = <EmptyState icon="bills" title={t('bills.noBills')} hint={t('bills.noBillsHint')} />;
  } else {
    list = (
      <View style={styles.list} testID="bills-list">
        {shown.map((b) => (
          <BillCard
            key={b.id}
            bill={b}
            t={t}
            onEdit={() => setEditing(b)}
            onDelete={() => setDeleting(b)}
          />
        ))}
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={[styles.scroll, desktop && styles.scrollWide]}>
        {desktop ? (
          <>
            <View style={styles.colMain}>
              {viewSwitch}
              {slicer}
              {view === 'sales' && loading && loadedDay === day ? <ActivityIndicator color={colors.primary} /> : null}
              {view === 'sales' ? list : purchaseList}
            </View>
            <View style={styles.colSide}>{view === 'sales' ? summaryCard : purchaseCard}</View>
          </>
        ) : (
          <>
            {viewSwitch}
            {slicer}
            {view === 'sales' ? summaryCard : purchaseCard}
            {view === 'sales' ? list : purchaseList}
          </>
        )}
      </ScrollView>
      {picking ? (
        <DatePicker
          value={day}
          max={today}
          locale={locale}
          onPick={(d) => {
            setPicking(false);
            setDay(d);
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
      {editing ? <EditBillSheet bill={editing} onClose={() => setEditing(null)} /> : null}
      {deleting ? <DeleteBillConfirm bill={deleting} onClose={() => setDeleting(null)} /> : null}
    </View>
  );
}

function BillCard({
  bill,
  t,
  onEdit,
  onDelete,
}: {
  bill: DayBill;
  t: TFn;
  onEdit(): void;
  onDelete(): void;
}) {
  const mode = payBucket(bill.payment_mode);
  return (
    <View style={[styles.card, shadow.sm]} testID={`bill-${billRef(bill)}`}>
      <View style={styles.billHead}>
        <View style={styles.flex}>
          <Text style={styles.billNo}>{t('bills.billRef', { n: billRef(bill) })}</Text>
          <Text style={styles.muted}>
            {timeOf(bill.created_at)} · {t.n('common.item1', 'common.itemN', bill.items.length)}
          </Text>
        </View>
        <Pill
          label={paymentLabel(bill.payment_mode)}
          color={MODE_STYLE[mode].fg}
          bg={MODE_STYLE[mode].bg}
        />
      </View>
      <View style={styles.items}>
        {bill.items.map((it, i) => (
          <View key={i} style={[styles.itemRow, i > 0 && styles.itemRule]}>
            <View style={styles.flex}>
              <Text style={styles.itemName}>{it.name}</Text>
              <Text style={styles.muted}>
                {fmtQty(it.qty)} {unitLabel(it.unit as Unit, it.name)} × {formatINR(it.rate_paise)}
              </Text>
            </View>
            <Text style={styles.itemAmount}>{formatINR(it.amount_paise)}</Text>
          </View>
        ))}
      </View>
      <View style={styles.billFoot}>
        <Text style={styles.footLabel}>{t('bills.total')}</Text>
        <Text style={styles.footAmount}>{formatINR(bill.total_paise)}</Text>
      </View>
      <View style={styles.billActions}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={`${t('bills.edit')} ${t('bills.billRef', { n: billRef(bill) })}`}
          onPress={onEdit}
          style={styles.actionBtn}
          testID={`bill-edit-${billRef(bill)}`}
        >
          <Icon name="receipt" size={20} color={colors.primaryDark} strokeWidth={2.5} />
          <Text style={styles.actionText}>{t('bills.edit')}</Text>
        </PressableScale>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={`${t('bills.delete')} ${t('bills.billRef', { n: billRef(bill) })}`}
          onPress={onDelete}
          style={[styles.actionBtn, styles.actionDanger]}
          testID={`bill-delete-${billRef(bill)}`}
        >
          <Icon name="trash" size={20} color={colors.danger} strokeWidth={2.5} />
          <Text style={[styles.actionText, styles.actionDangerText]}>{t('bills.delete')}</Text>
        </PressableScale>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: {
    padding: space.md,
    gap: space.md,
    paddingBottom: space.xl,
    width: '100%',
    maxWidth: 900,
    alignSelf: 'center',
  },
  scrollWide: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.lg,
    padding: space.lg,
    maxWidth: 1280,
  },
  colMain: { flex: 8, minWidth: 0, gap: space.md },
  colSide: { flex: 4, minWidth: 0, gap: space.md },
  flex: { flex: 1, minWidth: 0 },
  center: { alignItems: 'center', gap: space.sm, paddingVertical: space.xl },
  off: { opacity: 0.35 },
  muted: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.textMuted,
  },

  slicer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.xs, flexGrow: 1 },
  stepBtn: {
    width: ms(56),
    height: ms(56),
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dateBtn: {
    flex: 1,
    minWidth: 0,
    height: ms(56),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dateText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    fontWeight: '800',
    color: colors.text,
  },
  quick: { flexDirection: 'row', gap: space.sm },
  chip: {
    minHeight: ms(48),
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipOn: { backgroundColor: colors.primary },
  chipText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.primaryDark,
  },
  chipTextOn: { color: colors.onPrimary },

  card: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    gap: space.sm,
  },
  label: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textMuted,
  },
  total: { color: colors.primaryDark },
  modes: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  modeTile: {
    flexGrow: 1,
    flexBasis: 120,
    borderRadius: radius.md,
    padding: space.sm + 2,
    gap: 2,
  },
  modeName: { fontFamily: fonts.body, fontSize: fontSize.small - 2, fontWeight: '800' },
  modeAmount: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  modeCount: { fontFamily: fonts.body, fontSize: fontSize.small - 4, fontWeight: '600' },
  errorText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.danger,
  },

  list: { gap: space.md },
  billHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  billNo: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '900',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  items: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
  },
  itemRule: { borderTopWidth: 1, borderTopColor: colors.surfaceMuted },
  itemName: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 1,
    fontWeight: '700',
    color: colors.text,
  },
  itemAmount: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 1,
    fontWeight: '700',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  billFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  billActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm },
  actionBtn: {
    minHeight: ms(48),
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
  },
  actionDanger: { borderColor: colors.danger },
  actionText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.primaryDark,
  },
  actionDangerText: { color: colors.danger },
  footLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '800',
    color: colors.text,
  },
  footAmount: {
    fontFamily: fonts.display,
    fontSize: fontSize.large,
    color: colors.primaryDark,
    fontVariant: ['tabular-nums'],
  },
});
