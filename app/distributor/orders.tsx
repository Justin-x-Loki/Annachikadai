// Distributor inbox (distributor mode, 0023): live orders from every shop it serves, grouped New /
// Accepted / On the way, with a filter per shop. Accept with an ETA, reject, change the ETA, mark
// dispatched, mark delivered (which moves the shop's stock).
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';

import type { SupplyOrder, SupplyStatus } from '@shared/contracts/types.ts';

import { istDayRangeIso, istTodayYmd } from '@/lib/billDay';
import { useT } from '@/lib/i18n';
import { useSupplyOrders } from '@/lib/realtime';
import { distributorActions } from '@/lib/supply';
import { acceptSupplyOrder, advanceSupplyOrder, getDistributorOrders, rejectSupplyOrder, setSupplyEta } from '@/lib/supplyDb';
import { EtaPicker } from '@/distributor/EtaPicker';
import { shopLabel, useDistributorShops } from '@/distributor/distributorStore';
import { supplyErrorText } from '@/owner/supplyDraft';
import { useSession } from '@/session';
import { statusLabel } from '@/supply/labels';
import { ActionButton, Segmented, SheetModal, SupplyOrderCard, supplyStyles } from '@/supply/ui';
import { BigButton, colors, DESKTOP_MIN_WIDTH, EmptyState, fonts, fontSize, radius, showToast, space, ms } from '@/ui';

const GROUPS: { status: SupplyStatus; word: 'dist.groupNew' | 'dist.groupAccepted' | 'dist.groupDispatched' }[] = [
  { status: 'placed', word: 'dist.groupNew' },
  { status: 'accepted', word: 'dist.groupAccepted' },
  { status: 'dispatched', word: 'dist.groupDispatched' },
];

type Dialog =
  | { kind: 'accept' | 'eta'; order: SupplyOrder }
  | { kind: 'reject'; order: SupplyOrder }
  | { kind: 'deliver'; order: SupplyOrder };

export default function DistributorOrders() {
  const t = useT();
  const { width } = useWindowDimensions();
  const desktop = width >= DESKTOP_MIN_WIDTH;
  const distributorId = useSession((s) => s.distributor?.id ?? null);
  const shops = useDistributorShops((s) => s.shops);
  const [shop, setShop] = useState<string>('all');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');

  const today = istTodayYmd();
  const live = useSupplyOrders(
    'distributor',
    distributorId,
    () => {
      const { from, to } = istDayRangeIso(today);
      return getDistributorOrders(distributorId!, from, to);
    },
    today,
  );
  useEffect(() => {
    void useDistributorShops.getState().ensure(live.orders.map((o) => o.shop_id));
  }, [live.orders]);

  const shown = live.orders.filter((o) => shop === 'all' || o.shop_id === shop);
  const shopIds = [...new Set(live.orders.map((o) => o.shop_id))];

  const run = async (fn: () => Promise<SupplyOrder>) => {
    setBusy(true);
    try {
      const o = await fn();
      live.put(o);
      showToast(t('dist.updated', { ref: o.order_ref, status: statusLabel(o.status) }), 'info');
      setDialog(null);
      setReason('');
    } catch (e) {
      showToast(t('dist.failed', { error: supplyErrorText(e) }), 'error');
    } finally {
      setBusy(false);
    }
  };

  const actionsFor = (o: SupplyOrder) =>
    distributorActions(o).map((a) => {
      switch (a) {
        case 'accept':
          return <ActionButton key={a} label={t('dist.accept')} icon="check" tone="solid" onPress={() => setDialog({ kind: 'accept', order: o })} testID={`dist-accept-${o.order_ref}`} />;
        case 'reject':
          return <ActionButton key={a} label={t('dist.reject')} icon="x" tone="danger" onPress={() => setDialog({ kind: 'reject', order: o })} testID={`dist-reject-${o.order_ref}`} />;
        case 'eta':
          return <ActionButton key={a} label={t('dist.changeEta')} icon="clock" onPress={() => setDialog({ kind: 'eta', order: o })} testID={`dist-eta-${o.order_ref}`} />;
        case 'dispatch':
          return <ActionButton key={a} label={t('dist.dispatch')} icon="truck" tone="solid" disabled={busy} onPress={() => void run(() => advanceSupplyOrder(o.id))} testID={`dist-dispatch-${o.order_ref}`} />;
        case 'deliver':
          return <ActionButton key={a} label={t('dist.deliver')} icon="checkCircle" tone="solid" onPress={() => setDialog({ kind: 'deliver', order: o })} testID={`dist-deliver-${o.order_ref}`} />;
      }
    });

  const groups = GROUPS.map((g) => ({ ...g, orders: shown.filter((o) => o.status === g.status) }));
  const empty = groups.every((g) => g.orders.length === 0);

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.scroll}>
        {desktop ? <Text style={styles.title}>{t('dist.titleOrders')}</Text> : null}
        {shopIds.length > 1 ? (
          <Segmented
            options={[{ key: 'all', label: t('dist.allShops') }, ...shopIds.map((id) => ({ key: id, label: shops.get(id)?.name ?? id.slice(0, 8) }))]}
            value={shop}
            onChange={setShop}
            testID="dist-shop-filter"
          />
        ) : null}
        {live.loading ? <ActivityIndicator color={colors.primary} size="large" /> : null}
        {live.error ? <Text style={supplyStyles.error}>{t('supply.loadFailed', { error: live.error })}</Text> : null}
        {!live.loading && empty ? <EmptyState icon="inbox" title={t('dist.noOrders')} hint={t('dist.noOrdersHint')} /> : null}
        <View style={[styles.groups, desktop && styles.groupsWide]}>
          {groups.map((g) =>
            g.orders.length === 0 ? null : (
              <View key={g.status} style={[styles.group, desktop && styles.groupWide]} testID={`dist-group-${g.status}`}>
                <Text style={styles.groupTitle}>
                  {t(g.word)} ({g.orders.length})
                </Text>
                {g.orders.map((o) => (
                  <SupplyOrderCard key={o.id} order={o} who={shopLabel(shops, o.shop_id)} actions={actionsFor(o)} />
                ))}
              </View>
            ),
          )}
        </View>
      </ScrollView>

      {dialog && (dialog.kind === 'accept' || dialog.kind === 'eta') ? (
        <EtaPicker
          title={`${dialog.order.order_ref} · ${shopLabel(shops, dialog.order.shop_id)}`}
          busy={busy}
          onClose={() => setDialog(null)}
          onPick={(iso) => void run(() => (dialog.kind === 'accept' ? acceptSupplyOrder(dialog.order.id, iso) : setSupplyEta(dialog.order.id, iso)))}
        />
      ) : null}
      {dialog?.kind === 'reject' ? (
        <SheetModal title={t('dist.rejectTitle', { ref: dialog.order.order_ref })} onClose={() => setDialog(null)} busy={busy} testID="dist-reject-sheet">
          <TextInput
            value={reason}
            onChangeText={setReason}
            placeholder={t('dist.rejectReason')}
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            maxLength={200}
          />
          <BigButton label={t('dist.reject')} icon="x" variant="danger" disabled={busy} onPress={() => void run(() => rejectSupplyOrder(dialog.order.id, reason.trim() || null))} testID="dist-reject-confirm" />
        </SheetModal>
      ) : null}
      {dialog?.kind === 'deliver' ? (
        <SheetModal title={t('dist.deliverTitle', { ref: dialog.order.order_ref })} onClose={() => setDialog(null)} busy={busy} testID="dist-deliver-sheet">
          <Text style={supplyStyles.muted}>{shopLabel(shops, dialog.order.shop_id)}</Text>
          <Text style={supplyStyles.muted}>{t('dist.deliverBody')}</Text>
          <BigButton label={t('dist.deliver')} icon="checkCircle" disabled={busy} onPress={() => void run(() => advanceSupplyOrder(dialog.order.id))} testID="dist-deliver-confirm" />
        </SheetModal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: space.md, gap: space.md, paddingBottom: space.xl, width: '100%', maxWidth: 1400, alignSelf: 'center' },
  title: { fontFamily: fonts.body, fontSize: fontSize.title, fontWeight: '900', color: colors.text },
  groups: { gap: space.lg },
  groupsWide: { flexDirection: 'row', alignItems: 'flex-start' },
  group: { gap: space.md },
  groupWide: { flex: 1, minWidth: 0 },
  groupTitle: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '900', color: colors.text },
  input: {
    minHeight: ms(52),
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    color: colors.text,
  },
});
