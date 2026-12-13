import { useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { CustomerOrder, CustomerOrderItem, OrderStatus } from '@shared/contracts/types.ts';

import { supabase } from '@/lib/supabase';
import { useOrderChannel } from '@/lib/realtime';
import {
  Card,
  colors,
  EmptyState,
  FadeIn,
  fontSize,
  Gradient,
  gradients,
  Icon,
  LineItemRow,
  MoneyText,
  radius,
  SectionTitle,
  shadow,
  space,
  fonts,
  ms,
} from '@/ui';
import { createTts } from '@/voice/tts';
import { getUiLanguage, type MsgKey, t as tr, useT } from '@/lib/i18n';

const STEPS: { key: OrderStatus; label: MsgKey }[] = [
  { key: 'placed', label: 'cust.placed' },
  { key: 'ready', label: 'cust.ready' },
  { key: 'completed', label: 'cust.completed' },
];

function stepIndex(status: OrderStatus): number {
  return Math.max(
    0,
    STEPS.findIndex((s) => s.key === status),
  );
}

export default function OrderScreen() {
  const t = useT();
  const { orderId } = useLocalSearchParams<{ orderId: string }>();
  const { order: live } = useOrderChannel(orderId ?? null);
  const [loaded, setLoaded] = useState<CustomerOrder | null>(null);
  const [items, setItems] = useState<CustomerOrderItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const tts = useMemo(() => createTts(), []);
  const lastStatus = useRef<OrderStatus | null>(null);

  // Direct reads (RLS lets a customer read their own order and its items).
  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    (async () => {
      const [o, i] = await Promise.all([
        supabase.from('customer_orders').select('*').eq('id', orderId).maybeSingle(),
        supabase.from('customer_order_items').select('*').eq('order_id', orderId).order('id'),
      ]);
      if (cancelled) return;
      if (o.error || i.error) setError(tr('cust.orderFailed'));
      else if (!o.data) setError(tr('cust.orderNotFound'));
      else {
        setLoaded(o.data as unknown as CustomerOrder);
        setItems((i.data ?? []) as unknown as CustomerOrderItem[]);
      }
      setLoading(false);
    })().catch(() => {
      if (!cancelled) {
        setError(tr('cust.orderFailed'));
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
      tts.cancel();
    };
  }, [orderId, tts]);

  const order = live ?? loaded;
  const status = order?.status;
  const code = order?.order_code;

  // Notify only on a real transition into 'ready' (not on first load).
  useEffect(() => {
    if (!status) return;
    const prev = lastStatus.current;
    lastStatus.current = status;
    if (prev !== null && prev !== 'ready' && status === 'ready' && code) {
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification(tr('cust.readyTitle'), { body: tr('cust.readyBody', { code }) });
        }
      } catch {
        /* notifications unsupported in this context */
      }
      tts.speak(tr('cust.readySpeak', { code }), getUiLanguage());
    }
  }, [status, code, tts]);

  if (loading && !order) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }
  if (!order) {
    return (
      <View style={styles.center}>
        <EmptyState icon="alert" title={error ?? t('cust.orderNotFound')} />
      </View>
    );
  }

  const cancelled = order.status === 'cancelled';
  const idx = stepIndex(order.status);
  const ready = order.status === 'ready';

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.root}>
      <FadeIn>
        <View style={[styles.ticket, shadow.lg]}>
          <Gradient colors={ready ? gradients.leaf : gradients.saffron} />
          <View style={[styles.blob, styles.blobA]} />
          <View style={[styles.blob, styles.blobB]} />
          <Text style={styles.ticketLabel}>{t('cust.codeLabel')}</Text>
          <Text
            style={styles.code}
            testID="order-code"
            accessibilityLabel={`Order code ${order.order_code.split('').join(' ')}`}
          >
            {order.order_code}
          </Text>
          <View style={styles.ticketHint}>
            <Icon name="store" size={18} color="#FFFFFF" />
            <Text style={styles.ticketHintText}>{t('cust.showCode')}</Text>
          </View>
          {/* Ticket notches */}
          <View style={[styles.notch, styles.notchL]} />
          <View style={[styles.notch, styles.notchR]} />
        </View>
      </FadeIn>

      {cancelled ? (
        <View style={styles.cancelled} testID="order-cancelled">
          <Icon name="x" size={24} color={colors.danger} strokeWidth={3} />
          <Text style={styles.error}>{t('cust.cancelled')}</Text>
        </View>
      ) : (
        <Card>
          <View style={styles.timeline} testID="order-timeline">
            {STEPS.map((s, i) => {
              const done = i <= idx;
              const current = i === idx;
              return (
                <View key={s.key} style={styles.step}>
                  {i > 0 ? (
                    <View style={[styles.connector, i <= idx && styles.connectorDone]} />
                  ) : null}
                  <View style={[styles.dot, done && styles.dotDone, current && shadow.glow]}>
                    {done ? (
                      <Icon name="check" size={24} color={colors.onPrimary} strokeWidth={3.5} />
                    ) : (
                      <Text style={styles.dotText}>{String(i + 1)}</Text>
                    )}
                  </View>
                  <Text style={[styles.stepLabel, current && styles.stepCurrent]}>{t(s.label)}</Text>
                </View>
              );
            })}
          </View>
        </Card>
      )}
      {ready ? (
        <FadeIn>
          <View style={styles.readyBox}>
            <View style={styles.readyIcon}>
              <Icon name="bag" size={28} color="#FFFFFF" />
            </View>
            <Text style={styles.ready}>{t('cust.readyLine')}</Text>
          </View>
        </FadeIn>
      ) : null}

      <Card>
        <SectionTitle
          title={t('cust.items')}
          icon="receipt"
          right={<Text style={styles.count}>{items.length}</Text>}
        />
        <View style={styles.items}>
          {items.map((it) => (
            <LineItemRow
              key={it.id}
              name={it.name}
              qty={it.qty}
              unit={it.unit}
              ratePaise={it.rate_paise}
              amountPaise={it.amount_paise}
            />
          ))}
        </View>
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>{t('common.total')}</Text>
          <MoneyText paise={order.total_paise} total />
        </View>
      </Card>
      <View style={styles.payNote}>
        <Icon name="cash" size={22} color={colors.leaf} />
        <Text style={styles.payNoteText}>{t('cust.payAtShop')}</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  root: {
    padding: space.lg,
    gap: space.md,
    flexGrow: 1,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
    backgroundColor: colors.bg,
  },
  ticket: {
    borderRadius: radius.lg + 4,
    paddingVertical: space.lg,
    paddingHorizontal: space.md,
    alignItems: 'center',
    overflow: 'hidden',
  },
  blob: { position: 'absolute', borderRadius: ms(999), backgroundColor: 'rgba(255,255,255,0.10)' },
  blobA: { width: ms(220), height: ms(220), top: -90, right: -60 },
  blobB: { width: ms(150), height: ms(150), bottom: -70, left: -40 },
  ticketLabel: {
    fontFamily: fonts.body,
    color: 'rgba(255,255,255,0.9)',
    fontSize: ms(15),
    fontWeight: '900',
    letterSpacing: 3,
  },
  code: {
    fontFamily: fonts.body,
    fontSize: ms(112),
    lineHeight: ms(124),
    fontWeight: '900',
    letterSpacing: 10,
    textAlign: 'center',
    color: '#FFFFFF',
  },
  ticketHint: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  ticketHintText: {
    fontFamily: fonts.body,
    color: '#FFFFFF',
    fontSize: fontSize.small - 2,
    fontWeight: '700',
  },
  notch: {
    position: 'absolute',
    top: '50%',
    width: ms(28),
    height: ms(28),
    marginTop: -14,
    borderRadius: ms(14),
    backgroundColor: colors.bg,
  },
  notchL: { left: -14 },
  notchR: { right: -14 },
  error: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    color: colors.danger,
    fontWeight: '800',
  },
  cancelled: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
  },
  readyBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.leafSoft,
    borderWidth: 2,
    borderColor: colors.leaf,
  },
  readyIcon: {
    width: ms(52),
    height: ms(52),
    borderRadius: ms(26),
    backgroundColor: colors.leaf,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ready: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '900',
    color: colors.leaf,
    flex: 1,
  },
  timeline: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.sm },
  step: { alignItems: 'center', gap: space.xs, flex: 1 },
  connector: {
    position: 'absolute',
    top: 24,
    right: '50%',
    width: '100%',
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.border,
  },
  connectorDone: { backgroundColor: colors.primary },
  dot: {
    width: ms(52),
    height: ms(52),
    borderRadius: ms(26),
    borderWidth: 3,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    zIndex: 1,
  },
  dotDone: { backgroundColor: colors.primary, borderColor: colors.primary },
  dotText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '900',
    color: colors.textMuted,
  },
  stepLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: colors.textMuted,
    fontWeight: '700',
  },
  stepCurrent: { color: colors.text, fontWeight: '900' },
  count: {
    fontFamily: fonts.body,
    fontSize: fontSize.small - 2,
    fontWeight: '800',
    color: colors.textMuted,
  },
  items: { gap: space.sm },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: space.sm,
    marginTop: space.xs,
    borderTopWidth: 2,
    borderTopColor: colors.border,
    borderStyle: 'dashed',
  },
  totalLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.large,
    fontWeight: '800',
    color: colors.text,
  },
  payNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.sm + 4,
    borderRadius: radius.md,
    backgroundColor: colors.leafSoft,
  },
  payNoteText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: colors.leaf,
    fontWeight: '700',
    flexShrink: 1,
  },
});
