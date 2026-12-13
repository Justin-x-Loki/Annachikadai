// Distributor transaction box (distributor mode, 0023): every order of a day as one row keyed by its
// SO- id (search any id), with the day's totals and what each shop still owes. Tap a row for its lines.
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';

import type { SupplyOrder } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { addDaysYmd, istDayRangeIso, istTodayYmd } from '@/lib/billDay';
import { saveCustomerLanguage, setUiLanguage, useT, useUiLanguage } from '@/lib/i18n';
import { findDistributorOrder, getDistributorOrders, getDistributorSummary, type DistributorSummary } from '@/lib/supplyDb';
import { shopLabel, useDistributorShops } from '@/distributor/distributorStore';
import { DatePicker } from '@/owner/DatePicker';
import { useSession } from '@/session';
import { cashPaid, dayLabel, kindLabel, payModeLabel, statusLabel, STATUS_STYLE } from '@/supply/labels';
import { SupplyOrderCard, supplyStyles, useLocale } from '@/supply/ui';
import { colors, DESKTOP_MIN_WIDTH, EmptyState, fonts, fontSize, Icon, LanguageButtons, Pill, PressableScale, radius, shadow, showToast, space, ms } from '@/ui';

export default function DistributorBox() {
  const t = useT();
  const locale = useLocale();
  const lang = useUiLanguage();
  const { width } = useWindowDimensions();
  const desktop = width >= DESKTOP_MIN_WIDTH;
  const distributorId = useSession((s) => s.distributor?.id ?? null);
  const shops = useDistributorShops((s) => s.shops);

  const [today, setToday] = useState(istTodayYmd);
  const [day, setDay] = useState(istTodayYmd);
  const [picking, setPicking] = useState(false);
  const [orders, setOrders] = useState<SupplyOrder[] | null>(null);
  const [summary, setSummary] = useState<DistributorSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<SupplyOrder | null>(null);

  const load = useCallback(
    async (d: string) => {
      if (!distributorId) return;
      setOrders(null);
      setError(null);
      const { from, to } = istDayRangeIso(d);
      try {
        const [all, sum] = await Promise.all([getDistributorOrders(distributorId, from, to), getDistributorSummary(from, to)]);
        // The box lists the day's orders only (the inbox shows the open ones).
        setOrders(all.filter((o) => o.created_at >= from && o.created_at < to));
        setSummary(sum);
        void useDistributorShops.getState().ensure(all.map((o) => o.shop_id));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setOrders([]);
      }
    },
    [distributorId],
  );

  useFocusEffect(
    useCallback(() => {
      setToday(istTodayYmd());
      void load(day);
    }, [load, day]),
  );

  const search = async () => {
    if (!distributorId || !query.trim()) return setFound(null);
    try {
      const o = await findDistributorOrder(distributorId, query.trim());
      if (!o) showToast(t('dist.notFound', { ref: query.trim() }), 'error');
      setFound(o);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const dateText = dayLabel(day, locale);
  const tiles: { label: string; value: number; fg: string; bg: string }[] = summary
    ? [
        { label: t('dist.delivered'), value: summary.delivered_paise, fg: colors.primaryDark, bg: colors.primarySoft },
        { label: t('dist.received'), value: summary.received_paise, fg: colors.onMint, bg: colors.mint },
        { label: t('dist.outstanding'), value: summary.outstanding_paise, fg: colors.warn, bg: colors.warnBg },
        { label: t('dist.creditIssued'), value: summary.credit_issued_paise, fg: colors.textMuted, bg: colors.surfaceAlt },
      ]
    : [];

  const summaryCard = (
    <View style={[supplyStyles.card, shadow.sm]} testID="dist-box-summary">
      <Text style={supplyStyles.label}>
        {dateText} · {t('dist.ordersCount', { n: summary?.orders ?? 0 })}
      </Text>
      <View style={styles.tiles}>
        {tiles.map((x) => (
          <View key={x.label} style={[styles.tile, { backgroundColor: x.bg }]}>
            <Text style={[styles.tileName, { color: x.fg }]}>{x.label}</Text>
            <Text style={[styles.tileAmount, { color: x.fg }]}>{formatINR(x.value)}</Text>
          </View>
        ))}
      </View>
      {summary && summary.by_shop.length > 0 ? (
        <View style={styles.owes}>
          {summary.by_shop.map((s) => (
            <Text key={s.shop_id} style={supplyStyles.muted}>
              {t('dist.shopOwes', { shop: shopLabel(shops, s.shop_id), amount: formatINR(s.outstanding_paise) })}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );

  const slicer = (
    <View style={styles.slicer}>
      <PressableScale accessibilityRole="button" accessibilityLabel={t('bills.prevDay')} onPress={() => setDay(addDaysYmd(day, -1))} style={styles.stepBtn}>
        <Icon name="chevronLeft" size={26} color={colors.primaryDark} strokeWidth={2.75} />
      </PressableScale>
      <PressableScale accessibilityRole="button" onPress={() => setPicking(true)} style={styles.dateBtn} testID="dist-box-date">
        <Icon name="calendar" size={22} color={colors.primaryDark} />
        <Text style={styles.dateText}>{dateText}</Text>
      </PressableScale>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={t('bills.nextDay')}
        disabled={day >= today}
        onPress={() => setDay(addDaysYmd(day, 1))}
        style={[styles.stepBtn, day >= today && styles.off]}
      >
        <Icon name="chevronRight" size={26} color={colors.primaryDark} strokeWidth={2.75} />
      </PressableScale>
    </View>
  );

  const searchBox = (
    <View style={styles.searchRow}>
      <Icon name="search" size={20} color={colors.textMuted} />
      <TextInput
        value={query}
        onChangeText={(v) => {
          setQuery(v);
          if (!v.trim()) setFound(null);
        }}
        onSubmitEditing={() => void search()}
        placeholder={t('dist.search')}
        placeholderTextColor={colors.textMuted}
        autoCapitalize="characters"
        returnKeyType="search"
        style={styles.input}
        testID="dist-box-search"
      />
    </View>
  );

  const row = (o: SupplyOrder) => {
    const st = STATUS_STYLE[o.status];
    const pay =
      o.kind === 'return'
        ? t('dist.noPay')
        : o.pay_status === 'paid'
          ? `${payModeLabel(o.payment_mode)} · ${formatINR(cashPaid(o))}`
          : t('dist.unpaid');
    if (open === o.id) {
      return (
        <PressableScale key={o.id} accessibilityRole="button" onPress={() => setOpen(null)} to={0.99}>
          <SupplyOrderCard order={o} who={shopLabel(shops, o.shop_id)} />
        </PressableScale>
      );
    }
    return (
      <PressableScale key={o.id} accessibilityRole="button" onPress={() => setOpen(o.id)} style={[styles.row, shadow.sm]} to={0.99} testID={`dist-box-${o.order_ref}`}>
        <View style={styles.flex}>
          <Text style={styles.ref}>{o.order_ref}</Text>
          <Text style={supplyStyles.muted} numberOfLines={1}>
            {shopLabel(shops, o.shop_id)} · {kindLabel(o)}
          </Text>
          <Text style={[supplyStyles.muted, o.pay_status === 'unpaid' && o.status === 'delivered' ? styles.owing : null]}>{pay}</Text>
        </View>
        <View style={styles.rowRight}>
          <Text style={styles.amount}>{formatINR(o.total_paise)}</Text>
          <Pill label={statusLabel(o.status)} color={st.fg} bg={st.bg} />
        </View>
      </PressableScale>
    );
  };

  let list;
  if (orders === null) list = <ActivityIndicator color={colors.primary} size="large" />;
  else if (error) list = <Text style={supplyStyles.error}>{t('supply.loadFailed', { error })}</Text>;
  else if (orders.length === 0) list = <EmptyState icon="bills" title={t('dist.boxEmpty')} />;
  else list = <View style={styles.list}>{orders.map(row)}</View>;

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={[styles.scroll, desktop && styles.scrollWide]} keyboardShouldPersistTaps="handled">
        <View style={styles.colMain}>
          {desktop ? <Text style={styles.title}>{t('dist.titleBox')}</Text> : null}
          {searchBox}
          {found ? <SupplyOrderCard order={found} who={shopLabel(shops, found.shop_id)} testID="dist-box-found" /> : null}
          {slicer}
          {desktop ? null : summaryCard}
          {list}
        </View>
        <View style={desktop ? styles.colSide : undefined}>
          {desktop ? summaryCard : null}
          <LanguageButtons
            value={lang}
            onChange={(l) => {
              saveCustomerLanguage(l);
              setUiLanguage(l);
            }}
          />
        </View>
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
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: space.md, gap: space.md, paddingBottom: space.xl, width: '100%', maxWidth: 900, alignSelf: 'center' },
  scrollWide: { flexDirection: 'row', alignItems: 'flex-start', gap: space.lg, padding: space.lg, maxWidth: 1280 },
  colMain: { flex: 8, minWidth: 0, gap: space.md },
  colSide: { flex: 4, minWidth: 0, gap: space.md },
  flex: { flex: 1, minWidth: 0 },
  title: { fontFamily: fonts.body, fontSize: fontSize.title, fontWeight: '900', color: colors.text },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  tile: { flexGrow: 1, flexBasis: 120, borderRadius: radius.md, padding: space.sm + 2, gap: 2 },
  tileName: { fontFamily: fonts.body, fontSize: fontSize.small - 2, fontWeight: '800' },
  tileAmount: { fontFamily: fonts.body, fontSize: fontSize.base - 2, fontWeight: '800', fontVariant: ['tabular-nums'] },
  owes: { gap: 2 },
  slicer: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  stepBtn: { width: ms(56), height: ms(56), borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  dateBtn: { flex: 1, height: ms(56), flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  dateText: { fontFamily: fonts.body, fontSize: fontSize.base - 2, fontWeight: '800', color: colors.text },
  off: { opacity: 0.35 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: ms(52), paddingHorizontal: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  input: { flex: 1, fontFamily: fonts.body, fontSize: fontSize.base - 2, color: colors.text, minHeight: ms(48) },
  list: { gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  rowRight: { alignItems: 'flex-end', gap: space.xs },
  ref: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '900', color: colors.text, fontVariant: ['tabular-nums'] },
  amount: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '900', color: colors.text, fontVariant: ['tabular-nums'] },
  owing: { color: colors.warn, fontWeight: '800' },
});
