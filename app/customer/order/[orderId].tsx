import { useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { CustomerOrder, CustomerOrderItem, OrderStatus } from '@shared/contracts/types.ts';

import { supabase } from '@/lib/supabase';
import { useOrderChannel } from '@/lib/realtime';
import { colors, fontSize, LineItemRow, MoneyText, radius, space } from '@/ui';
import { createTts } from '@/voice/tts';

const STEPS: { key: OrderStatus; label: string }[] = [
  { key: 'placed', label: 'Placed' },
  { key: 'ready', label: 'Ready' },
  { key: 'completed', label: 'Completed' },
];

function stepIndex(status: OrderStatus): number {
  return Math.max(
    0,
    STEPS.findIndex((s) => s.key === status),
  );
}

export default function OrderScreen() {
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
      if (o.error || i.error) setError('Could not load your order. Please check your internet.');
      else if (!o.data) setError('Order not found.');
      else {
        setLoaded(o.data as unknown as CustomerOrder);
        setItems((i.data ?? []) as unknown as CustomerOrderItem[]);
      }
      setLoading(false);
    })().catch(() => {
      if (!cancelled) {
        setError('Could not load your order. Please check your internet.');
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
          new Notification('Your order is ready', { body: `Order ${code} is ready for pickup.` });
        }
      } catch {
        /* notifications unsupported in this context */
      }
      tts.speak(`Your order ${code} is ready`, 'en');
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
        <Text style={styles.error}>{error ?? 'Order not found.'}</Text>
      </View>
    );
  }

  const cancelled = order.status === 'cancelled';
  const idx = stepIndex(order.status);

  return (
    <ScrollView contentContainerStyle={styles.root}>
      <Text style={styles.label}>Your order code</Text>
      <Text style={styles.code} testID="order-code" accessibilityLabel={`Order code ${order.order_code.split('').join(' ')}`}>
        {order.order_code}
      </Text>
      <Text style={styles.hint}>Show this code at the shop counter.</Text>

      {cancelled ? (
        <Text style={styles.error} testID="order-cancelled">
          This order was cancelled.
        </Text>
      ) : (
        <View style={styles.timeline} testID="order-timeline">
          {STEPS.map((s, i) => {
            const done = i <= idx;
            return (
              <View key={s.key} style={styles.step}>
                <View style={[styles.dot, done && styles.dotDone]}>
                  <Text style={[styles.dotText, done && styles.dotTextDone]}>{done ? '✓' : String(i + 1)}</Text>
                </View>
                <Text style={[styles.stepLabel, i === idx && styles.stepCurrent]}>{s.label}</Text>
              </View>
            );
          })}
        </View>
      )}
      {order.status === 'ready' ? <Text style={styles.ready}>Your order is ready. Please collect it.</Text> : null}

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
        <Text style={styles.label}>Total</Text>
        <MoneyText paise={order.total_paise} total />
      </View>
      <Text style={styles.hint}>Pay at the shop when you pick up.</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { padding: space.lg, gap: space.md, backgroundColor: colors.bg, flexGrow: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg },
  label: { fontSize: fontSize.base, fontWeight: '800', color: colors.text },
  code: {
    fontSize: 120,
    lineHeight: 130,
    fontWeight: '900',
    letterSpacing: 8,
    textAlign: 'center',
    color: colors.primary,
  },
  hint: { fontSize: fontSize.small, color: colors.textMuted, textAlign: 'center' },
  error: { fontSize: fontSize.base, color: colors.danger, fontWeight: '700' },
  ready: { fontSize: fontSize.large, fontWeight: '800', color: colors.ok, textAlign: 'center' },
  timeline: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.md },
  step: { alignItems: 'center', gap: space.xs, flex: 1 },
  dot: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 3,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bg,
  },
  dotDone: { backgroundColor: colors.primary },
  dotText: { fontSize: fontSize.base, fontWeight: '800', color: colors.text },
  dotTextDone: { color: colors.onPrimary },
  stepLabel: { fontSize: fontSize.small, color: colors.textMuted, fontWeight: '600' },
  stepCurrent: { color: colors.text, fontWeight: '800' },
  items: { gap: space.sm, borderRadius: radius.md },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
});
