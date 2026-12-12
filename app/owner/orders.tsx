import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import type { CustomerOrder } from '@shared/contracts/types.ts';

import { markOrderReady } from '@/lib/db';
import { useShopOrders } from '@/lib/realtime';
import { pickupOrderToBill } from '@/owner/pickup';
import { useSession } from '@/session';
import {
  BigButton,
  Card,
  colors,
  EmptyState,
  FadeIn,
  fontSize,
  Gradient,
  gradients,
  Icon,
  MoneyText,
  Pill,
  radius,
  SectionTitle,
  shadow,
  showToast,
  space,
  type IconName,
  fonts,
  ms,
} from '@/ui';
import { type MsgKey, t as tr, type TFn, useT } from '@/lib/i18n';

/** Short double beep. Web Audio only; silently does nothing elsewhere or when blocked. */
function beep() {
  if (Platform.OS !== 'web') return;
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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

function ageText(iso: string, now: number, t: TFn): string {
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (mins < 1) return t('orders.justNow');
  if (mins < 60) return t('orders.minAgo', { m: mins });
  return t('orders.hourAgo', { h: Math.floor(mins / 60), m: mins % 60 });
}

const STATUS_LABEL: Record<string, MsgKey> = {
  placed: 'orders.statusNew',
  ready: 'orders.statusReady',
  completed: 'orders.statusDone',
};

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : tr('common.error');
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
  const t = useT();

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
      showToast(t('orders.readyToast', { code: order.order_code }));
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
      // Slot and "already on a bill" checks run before the RPC (audit 3.3).
      const known = orders.find((o) => o.order_code === code && o.status !== 'completed');
      const { order, billNo } = await pickupOrderToBill(code, known?.id);
      showToast(t('orders.toBill', { code: order.order_code, n: billNo }));
      setCode('');
      router.navigate('/owner/counter');
    } catch (e) {
      showToast(errorMessage(e), 'error');
    } finally {
      setPicking(false);
    }
  }

  const pending = orders.filter((o) => o.status === 'placed').length;

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={[styles.pickup, shadow.glow]}>
        <Gradient colors={gradients.saffron} />
        <View style={[styles.blob, styles.blobA]} />
        <View style={styles.pickupHead}>
          <View style={styles.pickupIcon}>
            <Icon name="bag" size={26} color="#FFFFFF" />
          </View>
          <View style={styles.flex}>
            <Text style={styles.pickupTitle}>{t('orders.atCounter')}</Text>
            <Text style={styles.pickupSub}>{t('orders.enterCode')}</Text>
          </View>
        </View>
        <View style={styles.pickupRow}>
          <TextInput
            testID="pickup-code"
            accessibilityLabel={t('orders.codeA11y')}
            value={code}
            onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 4))}
            onSubmitEditing={() => void onPickup()}
            keyboardType="number-pad"
            inputMode="numeric"
            maxLength={4}
            placeholder="0000"
            placeholderTextColor="#C9BBA6"
            style={styles.codeInput}
          />
          <BigButton
            testID="pickup-go"
            label={t('orders.pickUp')}
            variant="success"
            onPress={() => void onPickup()}
            disabled={code.length !== 4 || picking}
            style={styles.flex}
          />
        </View>
      </View>

      <SectionTitle
        title={t('orders.title')}
        icon="inbox"
        right={
          pending > 0 ? <Pill
              label={t('orders.newCount', { n: pending })}
              color="#FFFFFF"
              bg={colors.primary}
            /> : null
        }
      />
      {loading ? <ActivityIndicator size="large" color={colors.primary} /> : null}
      {!loading && orders.length === 0 ? (
        <Card>
          <EmptyState
            icon="inbox"
            title={t('orders.empty')}
            hint={t('orders.emptyHint')}
          />
        </Card>
      ) : null}

      {orders.map((o, i) => {
        const items = o.items ?? [];
        const done = o.status === 'completed';
        const st = STATUS_STYLE[o.status] ?? STATUS_STYLE.completed!;
        const isNew = highlight.has(o.id);
        return (
          <FadeIn key={o.id} delay={Math.min(i, 6) * 50}>
            <View
              testID={`order-${o.order_code}`}
              style={[styles.card, shadow.md, isNew && styles.cardNew, done && styles.cardDone]}
            >
              <View style={[styles.stripe, { backgroundColor: st.fg }]} />
              <View style={styles.cardTop}>
                <Text style={styles.code}>{o.order_code}</Text>
                <View style={styles.flex}>
                  <Pill
                    label={STATUS_LABEL[o.status] ? t(STATUS_LABEL[o.status]!) : o.status.toUpperCase()}
                    color={st.fg}
                    bg={st.bg}
                    icon={st.icon}
                  />
                </View>
                <View style={styles.age}>
                  <Icon name="clock" size={16} color={colors.textMuted} />
                  <Text style={styles.ageText}>{ageText(o.created_at, now, t)}</Text>
                </View>
              </View>
              <View style={styles.itemsBox}>
                <Text style={styles.count}>
                  {t.n('common.item1', 'common.itemN', items.length)}
                </Text>
                {items.map((it) => (
                  <View key={it.id} style={styles.itemRow}>
                    <View style={styles.qty}>
                      <Text style={styles.qtyText}>{it.qty}</Text>
                    </View>
                    <Text style={styles.item}>{it.name}</Text>
                  </View>
                ))}
              </View>
              <View style={styles.cardBottom}>
                <MoneyText paise={o.total_paise} total style={styles.total} />
                {o.status === 'placed' ? (
                  <BigButton
                    testID={`ready-${o.order_code}`}
                    label={t('orders.ready')}
                    icon="check"
                    variant="success"
                    onPress={() => void onReady(o)}
                    disabled={busy === o.id}
                  />
                ) : null}
              </View>
            </View>
          </FadeIn>
        );
      })}
    </ScrollView>
  );
}

const STATUS_STYLE: Record<string, { fg: string; bg: string; icon: IconName }> = {
  placed: { fg: colors.primary, bg: colors.primarySoft, icon: 'sparkle' },
  ready: { fg: colors.leaf, bg: colors.leafSoft, icon: 'check' },
  completed: { fg: colors.textMuted, bg: colors.surfaceAlt, icon: 'checkCircle' },
  cancelled: { fg: colors.danger, bg: colors.dangerSoft, icon: 'x' },
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.md, gap: space.md, width: '100%', maxWidth: 900, alignSelf: 'center' },
  flex: { flex: 1 },
  pickup: { gap: space.md, padding: space.md, borderRadius: radius.lg + 4, overflow: 'hidden' },
  blob: { position: 'absolute', borderRadius: ms(999), backgroundColor: 'rgba(255,255,255,0.10)' },
  blobA: { width: ms(220), height: ms(220), top: -100, right: -60 },
  pickupHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm + 4 },
  pickupIcon: {
    width: ms(48),
    height: ms(48),
    borderRadius: ms(24),
    backgroundColor: 'rgba(255,255,255,0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickupTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  pickupSub: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.9)',
  },
  pickupRow: { flexDirection: 'row', gap: space.sm, alignItems: 'center', flexWrap: 'wrap' },
  codeInput: {
    fontFamily: fonts.body,
    minHeight: ms(60),
    width: ms(160),
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    fontSize: fontSize.large + 4,
    fontWeight: '900',
    letterSpacing: 10,
    textAlign: 'center',
    color: colors.text,
    backgroundColor: '#FFFFFF',
  },
  card: {
    gap: space.sm + 2,
    padding: space.md,
    paddingLeft: space.md + 6,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  stripe: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 6 },
  cardNew: { backgroundColor: colors.warnBg, borderColor: colors.turmeric, borderWidth: 2 },
  cardDone: { opacity: 0.6 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space.md, flexWrap: 'wrap' },
  code: {
    fontFamily: fonts.body,
    fontSize: fontSize.title + 4,
    fontWeight: '900',
    color: colors.text,
    letterSpacing: 4,
  },
  age: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  ageText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: colors.textMuted,
    fontWeight: '700',
  },
  itemsBox: { gap: 6, padding: space.sm + 4, borderRadius: radius.md, backgroundColor: colors.bg },
  count: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '900',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  qty: {
    minWidth: ms(34),
    height: ms(30),
    paddingHorizontal: 6,
    borderRadius: 8,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '900',
    color: colors.primaryDark,
  },
  item: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    color: colors.text,
    fontWeight: '600',
    flexShrink: 1,
  },
  cardBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
  },
  total: { fontFamily: fonts.body, fontSize: fontSize.title },
});
