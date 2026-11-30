import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { CustomerOrder } from '@shared/contracts/types.ts';

import { markOrderReady, pickupOrder } from '@/lib/db';
import { useShopOrders } from '@/lib/realtime';
import { useBillStore } from '@/owner/billStore';
import { useSession } from '@/session';
import { BigButton, colors, fontSize, MoneyText, radius, showToast, space } from '@/ui';

/** Short double beep. Web Audio only; silently does nothing elsewhere or when blocked. */
function beep() {
  if (Platform.OS !== 'web') return;
  try {
    const Ctx =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [0, 0.22].forEach((at) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.2, ctx.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + at);
      osc.stop(ctx.currentTime + at + 0.2);
    });
    setTimeout(() => void ctx.close(), 800);
  } catch {
    // autoplay policy or no audio device: ignore
  }
}

function ageText(iso: string, now: number): string {
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  return `${Math.floor(mins / 60)} h ${mins % 60} min ago`;
}

const STATUS_LABEL: Record<string, string> = {
  placed: 'NEW',
  ready: 'READY',
  completed: 'DONE',
};

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong';
}

export default function Orders() {
  const shopId = useSession((s) => s.shop?.id ?? null);
  const { orders, loading } = useShopOrders(shopId);
  const [now, setNow] = useState(() => Date.now());
  const [highlight, setHighlight] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [picking, setPicking] = useState(false);
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // Detect orders that arrive after the first load: beep and highlight them.
  useEffect(() => {
    if (loading) return;
    if (seen.current === null) {
      seen.current = new Set(orders.map((o) => o.id));
      return;
    }
    const fresh = orders.filter((o) => o.status === 'placed' && !seen.current!.has(o.id));
    for (const o of orders) seen.current.add(o.id);
    if (fresh.length === 0) return;
    beep();
    setHighlight((h) => new Set([...h, ...fresh.map((o) => o.id)]));
    const ids = fresh.map((o) => o.id);
    const t = setTimeout(
      () =>
        setHighlight((h) => {
          const next = new Set(h);
          ids.forEach((id) => next.delete(id));
          return next;
        }),
      8000,
    );
    return () => clearTimeout(t);
  }, [orders, loading]);

  async function onReady(order: CustomerOrder) {
    setBusy(order.id);
    try {
      await markOrderReady({ p_order_code: order.order_code });
      showToast(`Order ${order.order_code} is ready`);
    } catch (e) {
      showToast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function onPickup() {
    if (code.length !== 4 || picking) return;
    setPicking(true);
    try {
      const order = await pickupOrder({ p_code: code });
      const billNo = useBillStore.getState().loadOrderIntoNewBill(order);
      showToast(`Order ${order.order_code} → Bill ${billNo}`);
      setCode('');
      router.navigate('/owner/counter');
    } catch (e) {
      showToast(errorMessage(e), 'error');
    } finally {
      setPicking(false);
    }
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.pickup}>
        <Text style={styles.heading}>Customer at the counter?</Text>
        <View style={styles.pickupRow}>
          <TextInput
            testID="pickup-code"
            accessibilityLabel="Order code"
            value={code}
            onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 4))}
            onSubmitEditing={() => void onPickup()}
            keyboardType="number-pad"
            inputMode="numeric"
            maxLength={4}
            placeholder="Order code"
            placeholderTextColor={colors.textMuted}
            style={styles.codeInput}
          />
          <BigButton
            testID="pickup-go"
            label="Pick up"
            onPress={() => void onPickup()}
            disabled={code.length !== 4 || picking}
          />
        </View>
      </View>

      <Text style={styles.heading}>Orders</Text>
      {loading ? <ActivityIndicator size="large" color={colors.primary} /> : null}
      {!loading && orders.length === 0 ? <Text style={styles.empty}>No orders yet</Text> : null}

      {orders.map((o) => {
        const items = o.items ?? [];
        const done = o.status === 'completed';
        return (
          <View
            key={o.id}
            testID={`order-${o.order_code}`}
            style={[styles.card, highlight.has(o.id) && styles.cardNew, done && styles.cardDone]}
          >
            <View style={styles.cardTop}>
              <Text style={styles.code}>{o.order_code}</Text>
              <View style={[styles.status, o.status === 'ready' && styles.statusReady]}>
                <Text style={styles.statusText}>{STATUS_LABEL[o.status] ?? o.status.toUpperCase()}</Text>
              </View>
              <Text style={styles.age}>{ageText(o.created_at, now)}</Text>
            </View>
            <Text style={styles.count}>
              {items.length} {items.length === 1 ? 'item' : 'items'}
            </Text>
            {items.map((i) => (
              <Text key={i.id} style={styles.item}>
                {i.qty} × {i.name}
              </Text>
            ))}
            <View style={styles.cardBottom}>
              <MoneyText paise={o.total_paise} total />
              {o.status === 'placed' ? (
                <BigButton
                  testID={`ready-${o.order_code}`}
                  label="Ready"
                  onPress={() => void onReady(o)}
                  disabled={busy === o.id}
                />
              ) : null}
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md },
  heading: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  empty: { fontSize: fontSize.base, color: colors.textMuted },
  pickup: { gap: space.sm, padding: space.md, backgroundColor: colors.surface, borderRadius: radius.md },
  pickupRow: { flexDirection: 'row', gap: space.md, alignItems: 'center', flexWrap: 'wrap' },
  codeInput: {
    minHeight: 56,
    minWidth: 180,
    borderWidth: 3,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    fontSize: fontSize.large,
    fontWeight: '800',
    letterSpacing: 6,
    color: colors.text,
    backgroundColor: colors.bg,
  },
  card: {
    gap: space.sm,
    padding: space.md,
    borderWidth: 3,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
  },
  cardNew: { backgroundColor: colors.warnBg, borderColor: colors.warn },
  cardDone: { opacity: 0.6 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space.md, flexWrap: 'wrap' },
  code: { fontSize: fontSize.total, fontWeight: '800', color: colors.text, letterSpacing: 4 },
  status: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.border,
  },
  statusReady: { borderColor: colors.ok },
  statusText: { fontSize: fontSize.small, fontWeight: '800', color: colors.text },
  age: { fontSize: fontSize.small, color: colors.textMuted },
  count: { fontSize: fontSize.base, fontWeight: '700', color: colors.text },
  item: { fontSize: fontSize.base, color: colors.text },
  cardBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
});
