// Owner Supply tab (distributor mode, migration 0023): order stock from the shop's distributor, or
// send back damaged / expired goods (swap, or a credit note), by voice through the bottom talk dock
// (supply mode) or by tap. Below: the shop's orders with status, ETA, Pay and Cancel.
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { CatalogueItem, SupplyOrder } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { useT } from '@/lib/i18n';
import { unitLabel } from '@/lib/lineQty';
import { useShopStock, useSupplyOrders } from '@/lib/realtime';
import { canCancel, canPay, isActive, marginPct } from '@/lib/supply';
import { cancelSupplyOrder, getShopSupplyOrders } from '@/lib/supplyDb';
import { useOwnerCatalogue } from '@/owner/catalogueStore';
import { istToday } from '@/owner/expiry';
import { ItemSearch } from '@/owner/ItemSearch';
import { useOwnerUi } from '@/owner/ownerUi';
import { sayInUiLanguage } from '@/owner/ownerVoice';
import { SupplyPaySheet } from '@/owner/SupplyPaySheet';
import { draftTotals, expiredQty, lineAmount, lowStockAdds, supplyErrorText, useSupplyDraft, type SupplyLine } from '@/owner/supplyDraft';
import { pickSupplyOption, pickSupplyQty, sendSupplyDraft, SUPPLY_QTY_CHOICES, useSupplyVoice } from '@/owner/supplyVoice';
import { useSession } from '@/session';
import { ActionButton, Segmented, SupplyOrderCard, supplyStyles } from '@/supply/ui';
import {
  BigButton,
  colors,
  DESKTOP_MIN_WIDTH,
  EmptyState,
  fonts,
  fontSize,
  Icon,
  PressableScale,
  radius,
  shadow,
  showToast,
  space,
  ms,
} from '@/ui';

function fmtQty(q: number): string {
  return String(Math.round(q * 1000) / 1000);
}

export default function SupplyScreen() {
  const t = useT();
  const shopId = useSession((s) => s.shop?.id ?? null);
  const { width } = useWindowDimensions();
  const desktop = width >= DESKTOP_MIN_WIDTH;

  const d = useSupplyDraft();
  const voice = useSupplyVoice();
  const catalogue = useOwnerCatalogue((s) => s.items);
  const index = useOwnerCatalogue((s) => s.index);
  const { levels } = useShopStock(shopId);
  const [paying, setPaying] = useState<SupplyOrder | null>(null);
  const [showPast, setShowPast] = useState(false);

  const supply = useSupplyOrders('shop', d.load === 'ready' ? shopId : null, () => getShopSupplyOrders(shopId!));

  useFocusEffect(
    useCallback(() => {
      useOwnerUi.getState().setSupplyOpen(true);
      void useSupplyDraft.getState().init(shopId);
      return () => useOwnerUi.getState().setSupplyOpen(false);
    }, [shopId]),
  );

  const totals = draftTotals(d.lines);
  const today = istToday();
  const active = supply.orders.filter(isActive);
  const past = supply.orders.filter((o) => !isActive(o));

  const addItem = (item: CatalogueItem, qty = 1) => {
    const r = d.add([{ item, qty }]);
    if (r.notCarried.length) showToast(t('supply.notCarriedVoice', { name: r.notCarried[0]! }), 'error');
  };

  const addLow = () => {
    const adds = lowStockAdds(catalogue, levels, new Set(d.lines.map((l) => l.shop_product_id)));
    if (adds.length === 0) return showToast(t('supply.addLowNone'), 'info');
    const r = d.add(adds);
    showToast(t('supply.addedLow', { n: r.added.length }), 'info');
  };

  const send = async () => {
    const r = await sendSupplyDraft();
    showToast(r.text, r.ok ? 'info' : 'error');
    if (r.ok) void supply.refetch();
  };

  const cancel = async (o: SupplyOrder) => {
    try {
      const c = await cancelSupplyOrder(o.id);
      supply.put(c);
      showToast(t('supply.cancelled', { ref: c.order_ref }), 'info');
    } catch (e) {
      showToast(t('supply.cancelFailed', { error: supplyErrorText(e) }), 'error');
    }
  };

  const say = (r: { text: string } | null) => {
    if (r?.text) sayInUiLanguage(r.text);
  };

  if (d.load === 'loading' || d.load === 'idle') {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }
  if (d.load !== 'ready') {
    const msg = d.load === 'missing' ? t('supply.needsUpdate') : d.load === 'none' ? t('supply.noDistributor') : t('supply.loadFailed', { error: d.error ?? '' });
    return (
      <View style={styles.center}>
        <EmptyState icon="truck" title={msg} />
        {d.load === 'error' ? (
          <BigButton label={t('bills.retry')} variant="secondary" size="compact" onPress={() => void useSupplyDraft.getState().init(shopId)} />
        ) : null}
      </View>
    );
  }

  const distributorCard = (
    <View style={[supplyStyles.card, shadow.sm]} testID="supply-distributor">
      <View style={styles.row}>
        <View style={styles.distIcon}>
          <Icon name="truck" size={28} color={colors.primaryDark} strokeWidth={2.25} />
        </View>
        <View style={styles.flex}>
          <Text style={supplyStyles.heading}>{d.distributor?.name}</Text>
          <Text style={supplyStyles.muted}>{[d.distributor?.area, d.distributor?.phone].filter(Boolean).join(' · ')}</Text>
        </View>
      </View>
      <View style={styles.moneyRow}>
        <View style={[styles.moneyTile, { backgroundColor: colors.mint }]}>
          <Text style={[styles.moneyText, { color: colors.onMint }]}>{t('supply.credit', { amount: formatINR(d.creditPaise) })}</Text>
        </View>
        <View style={[styles.moneyTile, { backgroundColor: d.duePaise > 0 ? colors.warnBg : colors.surfaceAlt }]}>
          <Text style={[styles.moneyText, { color: d.duePaise > 0 ? colors.warn : colors.textMuted }]}>
            {t('supply.dueTotal', { amount: formatINR(d.duePaise) })}
          </Text>
        </View>
      </View>
    </View>
  );

  const question =
    voice.qtyFor || (voice.ask && voice.ask.options.length > 0) ? (
      <View style={[supplyStyles.card, styles.askCard]} testID="supply-ask">
        <Text style={supplyStyles.heading}>
          {voice.qtyFor ? t('supply.howMany', { name: voice.qtyFor.label }) : voice.ask?.question}
        </Text>
        <View style={styles.chips}>
          {voice.qtyFor
            ? SUPPLY_QTY_CHOICES.map((q) => (
                <ActionButton key={q} label={`+${q}`} onPress={() => say(pickSupplyQty(q, index))} testID={`supply-qty-${q}`} />
              ))
            : voice.ask?.options.map((o) => (
                <ActionButton key={o.shop_product_id} label={o.label} onPress={() => say(pickSupplyOption(o.shop_product_id, index))} />
              ))}
          <ActionButton label={t('common.cancel')} tone="danger" onPress={() => useSupplyVoice.getState().clearAsk()} />
        </View>
      </View>
    ) : null;

  const draft = (
    <View style={[supplyStyles.card, shadow.sm]} testID="supply-draft">
      <Segmented
        options={[
          { key: 'restock', label: t('supply.kindRestock') },
          { key: 'return', label: t('supply.kindReturn') },
        ]}
        value={d.kind}
        onChange={(k) => d.setKind(k)}
        testID="supply-kind"
      />
      {d.kind === 'return' ? (
        <>
          <Segmented
            options={[
              { key: 'swap', label: t('supply.settleSwap') },
              { key: 'credit', label: t('supply.settleCredit') },
            ]}
            value={d.settle}
            onChange={(k) => d.setSettle(k)}
            testID="supply-settle"
          />
          <Segmented
            options={[
              { key: 'damaged', label: t('supply.reasonDamaged') },
              { key: 'expired', label: t('supply.reasonExpired') },
            ]}
            value={d.reason}
            onChange={(k) => d.setReason(k)}
            testID="supply-reason"
          />
        </>
      ) : null}
      <Text style={supplyStyles.heading}>{d.kind === 'return' ? t('supply.returnTitle') : t('supply.draftTitle')}</Text>
      {voice.feedback ? (
        <Text style={[styles.feedback, voice.feedback.kind === 'error' && styles.feedbackError]} testID="supply-feedback">
          {voice.feedback.text}
        </Text>
      ) : null}
      {d.lines.length === 0 ? (
        <View style={styles.emptyDraft}>
          <Icon name="mic" size={28} color={colors.primary} />
          <Text style={supplyStyles.muted}>{d.kind === 'return' ? t('supply.emptyReturn') : t('supply.emptyDraft')}</Text>
        </View>
      ) : (
        <View style={styles.lines} testID="supply-lines">
          {d.lines.map((l, i) => (
            <DraftLine key={l.shop_product_id} line={l} first={i === 0} isReturn={d.kind === 'return'} have={levels[l.shop_product_id]?.stock} expired={expiredQty(levels[l.shop_product_id], today)} />
          ))}
        </View>
      )}
      <ItemSearch variant="panel" onPick={(item) => addItem(item)} placeholder={t('bills.searchItem')} />
      {d.kind === 'restock' ? <ActionButton label={t('supply.addLow')} icon="plus" onPress={addLow} testID="supply-add-low" /> : null}
      {d.lines.length > 0 ? (
        <>
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>{d.kind === 'return' ? t('supply.returnValue') : t('supply.total')}</Text>
            <Text style={styles.totalAmount} testID="supply-total">
              {formatINR(totals.totalPaise)}
            </Text>
          </View>
          <Text style={supplyStyles.muted}>{t('supply.voiceHint')}</Text>
          <View style={styles.sendRow}>
            <BigButton label={t('supply.clear')} variant="ghost" size="compact" onPress={() => d.clear()} disabled={d.sending} />
            <BigButton
              label={d.sending ? t('supply.sending') : d.kind === 'return' ? t('supply.sendReturn') : t('supply.send')}
              icon="send"
              onPress={() => void send()}
              disabled={d.sending || totals.notCarried > 0}
              style={styles.flex}
              testID="supply-send"
            />
          </View>
        </>
      ) : null}
    </View>
  );

  const orders = (
    <View style={styles.orders}>
      <Text style={styles.sectionTitle}>{t('supply.myOrders')}</Text>
      {supply.loading ? <ActivityIndicator color={colors.primary} /> : null}
      {supply.error ? <Text style={supplyStyles.error}>{t('supply.loadFailed', { error: supply.error })}</Text> : null}
      {!supply.loading && active.length === 0 ? <Text style={supplyStyles.muted}>{t('supply.noOrders')}</Text> : null}
      {active.map((o) => (
        <SupplyOrderCard
          key={o.id}
          order={o}
          who={d.distributor?.name}
          actions={
            canPay(o) || canCancel(o) ? (
              <>
                {canCancel(o) ? <ActionButton label={t('supply.cancel')} icon="x" tone="danger" onPress={() => void cancel(o)} testID={`supply-cancel-${o.order_ref}`} /> : null}
                {canPay(o) ? (
                  <ActionButton label={t('supply.pay', { amount: formatINR(o.total_paise) })} icon="cash" tone="solid" onPress={() => setPaying(o)} testID={`supply-pay-${o.order_ref}`} />
                ) : null}
              </>
            ) : null
          }
        />
      ))}
      {past.length > 0 ? (
        <PressableScale accessibilityRole="button" onPress={() => setShowPast(!showPast)} style={styles.pastToggle} testID="supply-past-toggle">
          <Text style={styles.sectionTitle}>
            {t('supply.pastOrders')} ({past.length})
          </Text>
          <Icon name={showPast ? 'minus' : 'plus'} size={22} color={colors.primaryDark} />
        </PressableScale>
      ) : null}
      {showPast
        ? past.map((o) => (
            <SupplyOrderCard
              key={o.id}
              order={o}
              who={d.distributor?.name}
              actions={
                canPay(o) ? (
                  <ActionButton label={t('supply.pay', { amount: formatINR(o.total_paise) })} icon="cash" tone="solid" onPress={() => setPaying(o)} testID={`supply-pay-${o.order_ref}`} />
                ) : null
              }
            />
          ))
        : null}
    </View>
  );

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={[styles.scroll, desktop && styles.scrollWide]} keyboardShouldPersistTaps="handled">
        {desktop ? (
          <>
            <View style={styles.colMain}>
              {question}
              {draft}
            </View>
            <View style={styles.colSide}>
              {distributorCard}
              {orders}
            </View>
          </>
        ) : (
          <>
            {distributorCard}
            {question}
            {draft}
            {orders}
          </>
        )}
      </ScrollView>
      {paying ? (
        <SupplyPaySheet
          order={paying}
          distributor={d.distributor}
          creditPaise={d.creditPaise}
          onClose={() => setPaying(null)}
          onPaid={(o) => {
            supply.put(o);
            setPaying(null);
            void useSupplyDraft.getState().refreshMoney();
          }}
        />
      ) : null}
    </View>
  );
}

function DraftLine({ line, first, isReturn, have, expired }: { line: SupplyLine; first: boolean; isReturn: boolean; have?: number; expired: number }) {
  const t = useT();
  const d = useSupplyDraft.getState();
  const margin = line.cost_paise === null ? null : marginPct(line.shop_price_paise, line.cost_paise);
  const step = line.unit === 'pcs' ? 1 : 0.5;
  return (
    <View style={[styles.line, !first && styles.lineRule]} testID={`supply-line-${line.shop_product_id}`}>
      <View style={styles.flex}>
        <Text style={styles.lineName}>{line.name}</Text>
        {line.cost_paise === null ? (
          <Text style={supplyStyles.error}>{t('supply.notCarried')}</Text>
        ) : (
          <Text style={supplyStyles.muted}>
            {[t('supply.buy', { price: formatINR(line.cost_paise) }), t('supply.mrp', { price: formatINR(line.mrp_paise) }), !isReturn && margin !== null ? t('supply.margin', { pct: margin }) : null]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        )}
        {isReturn ? (
          <View style={styles.reasonRow}>
            <PressableScale accessibilityRole="button" onPress={() => d.toggleReason(line.shop_product_id)} style={styles.reasonChip}>
              <Text style={styles.reasonText}>{line.reason === 'expired' ? t('supply.reasonExpired') : t('supply.reasonDamaged')}</Text>
            </PressableScale>
            <Text style={supplyStyles.muted}>
              {line.reason === 'expired' ? t('supply.expiredHave', { qty: fmtQty(expired) }) : t('supply.have', { qty: fmtQty(Math.max(0, have ?? 0)) })}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={styles.stepper}>
        <PressableScale accessibilityRole="button" accessibilityLabel={t('bills.lessQty', { name: line.name })} onPress={() => d.setQty(line.shop_product_id, line.qty - step)} style={styles.stepBtn}>
          <Icon name={line.qty - step > 0 ? 'minus' : 'trash'} size={20} color={colors.primaryDark} strokeWidth={2.75} />
        </PressableScale>
        <Text style={styles.qty}>
          {fmtQty(line.qty)} {line.unit === 'pcs' ? '' : unitLabel(line.unit, line.name)}
        </Text>
        <PressableScale accessibilityRole="button" accessibilityLabel={t('bills.moreQty', { name: line.name })} onPress={() => d.setQty(line.shop_product_id, line.qty + step)} style={styles.stepBtn}>
          <Icon name="plus" size={20} color={colors.primaryDark} strokeWidth={2.75} />
        </PressableScale>
      </View>
      <Text style={styles.lineAmount}>{formatINR(lineAmount(line))}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.lg, backgroundColor: colors.bg },
  scroll: { padding: space.md, gap: space.md, paddingBottom: space.xl, width: '100%', maxWidth: 900, alignSelf: 'center' },
  scrollWide: { flexDirection: 'row', alignItems: 'flex-start', gap: space.lg, padding: space.lg, maxWidth: 1280 },
  colMain: { flex: 7, minWidth: 0, gap: space.md },
  colSide: { flex: 5, minWidth: 0, gap: space.md },
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  distIcon: { width: ms(52), height: ms(52), borderRadius: radius.md, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  moneyRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  moneyTile: { flexGrow: 1, flexBasis: 140, borderRadius: radius.md, padding: space.sm + 2 },
  moneyText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', fontVariant: ['tabular-nums'] },
  askCard: { borderColor: colors.primary, borderWidth: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  feedback: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.primaryDark },
  feedbackError: { color: colors.danger },
  emptyDraft: { alignItems: 'center', gap: space.sm, paddingVertical: space.md },
  lines: { borderTopWidth: 1, borderTopColor: colors.border, borderBottomWidth: 1, borderBottomColor: colors.border },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, flexWrap: 'wrap' },
  lineRule: { borderTopWidth: 1, borderTopColor: colors.surfaceMuted },
  lineName: { fontFamily: fonts.body, fontSize: fontSize.small + 1, fontWeight: '800', color: colors.text },
  lineAmount: { minWidth: ms(72), textAlign: 'right', fontFamily: fonts.body, fontSize: fontSize.small + 1, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  stepBtn: { width: ms(44), height: ms(44), borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  qty: { minWidth: ms(44), textAlign: 'center', fontFamily: fonts.body, fontSize: fontSize.base - 1, fontWeight: '900', color: colors.text, fontVariant: ['tabular-nums'] },
  reasonRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 4 },
  reasonChip: { paddingHorizontal: space.sm, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: colors.warnBg },
  reasonText: { fontFamily: fonts.body, fontSize: fontSize.small - 1, fontWeight: '800', color: colors.warn },
  totalRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  totalLabel: { fontFamily: fonts.body, fontSize: fontSize.small + 2, fontWeight: '800', color: colors.text },
  totalAmount: { fontFamily: fonts.display, fontSize: fontSize.large, color: colors.primaryDark, fontVariant: ['tabular-nums'] },
  sendRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  orders: { gap: space.md },
  sectionTitle: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '900', color: colors.text },
  pastToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: ms(48) },
});
