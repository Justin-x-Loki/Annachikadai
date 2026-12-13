import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { isSupabaseConfigured, SUPABASE_NOT_CONFIGURED_MESSAGE } from '@/lib/supabase';
import { DEMO_SHOPS, useSession } from '@/session';
import {
  BigButton,
  colors,
  FadeIn,
  fontSize,
  Gradient,
  gradients,
  Icon,
  PressableScale,
  radius,
  shadow,
  space,
  type IconName,
  fonts,
  ms,
} from '@/ui';

function ChoiceCard({
  icon,
  title,
  description,
  onPress,
  disabled,
  testID,
  tint = colors.primary,
  tintSoft = colors.primarySoft,
}: {
  icon: IconName;
  title: string;
  description: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  tint?: string;
  tintSoft?: string;
}) {
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={[styles.card, shadow.md, disabled && styles.cardOff]}
    >
      <View style={[styles.cardIcon, { backgroundColor: tintSoft }]}>
        <Icon name={icon} size={34} color={tint} strokeWidth={2.25} />
      </View>
      <View style={styles.cardText}>
        <Text style={styles.cardTitle}>{title}</Text>
        <Text style={styles.cardDesc}>{description}</Text>
      </View>
      <Icon name="chevronRight" size={28} color={colors.textMuted} />
    </PressableScale>
  );
}

const FEATURES: { icon: IconName; label: string }[] = [
  { icon: 'mic', label: 'Speak to bill' },
  { icon: 'search', label: 'Check stock' },
  { icon: 'bag', label: 'Skip the queue' },
];

export default function Login() {
  const insets = useSafeAreaInsets();
  const signInAsOwner = useSession((s) => s.signInAsOwner);
  const signInAsCustomer = useSession((s) => s.signInAsCustomer);
  const signInAsDistributor = useSession((s) => s.signInAsDistributor);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = busy || !isSupabaseConfigured;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
    // On success the route guard moves us away; leave busy on to avoid double taps.
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.root, { paddingBottom: insets.bottom + space.xl }]}
    >
      <View style={[styles.hero, { paddingTop: insets.top + space.xl }]}>
        <Gradient colors={gradients.saffron} />
        <View style={[styles.blob, styles.blobA]} />
        <View style={[styles.blob, styles.blobB]} />
        <FadeIn style={styles.heroInner}>
          <View style={[styles.logo, shadow.lg]}>
            <Icon name="store" size={52} color={colors.primary} strokeWidth={2} />
          </View>
          <Text style={styles.title}>Annachikadai</Text>
          <Text style={styles.tamil}>அண்ணாச்சி கடை</Text>
          <Text style={styles.sub}>Your neighbourhood shop, by voice</Text>
          <View style={styles.features}>
            {FEATURES.map((f) => (
              <View key={f.label} style={styles.feature}>
                <Icon name={f.icon} size={18} color="#FFFFFF" strokeWidth={2.5} />
                <Text style={styles.featureText}>{f.label}</Text>
              </View>
            ))}
          </View>
        </FadeIn>
      </View>

      <View style={styles.body}>
        {!isSupabaseConfigured ? (
          <View style={styles.configBox} accessibilityRole="alert" testID="backend-not-configured">
            <Icon name="alert" size={22} color={colors.warn} />
            <Text style={styles.configText}>{SUPABASE_NOT_CONFIGURED_MESSAGE}</Text>
          </View>
        ) : null}
        {!picking ? (
          <View style={styles.stack} key="roles">
            <FadeIn delay={80}>
              <Text style={styles.prompt}>How do you want to try it?</Text>
            </FadeIn>
            <FadeIn delay={140}>
              <ChoiceCard
                icon="receipt"
                title="I run a shop"
                description="Bill by voice, take pre-orders"
                onPress={() => setPicking(true)}
                disabled={locked}
                testID="try-owner"
              />
            </FadeIn>
            <FadeIn delay={200}>
              <ChoiceCard
                icon="bag"
                title="I'm a customer"
                description="Ask what's in stock, order ahead"
                onPress={() => void run(signInAsCustomer)}
                disabled={locked}
                testID="try-customer"
                tint={colors.leaf}
                tintSoft={colors.leafSoft}
              />
            </FadeIn>
            <FadeIn delay={260}>
              <ChoiceCard
                icon="truck"
                title="I supply shops"
                description="Take restock orders, set delivery times"
                onPress={() => void run(signInAsDistributor)}
                disabled={locked}
                testID="try-distributor"
                tint={colors.warn}
                tintSoft={colors.warnBg}
              />
            </FadeIn>
          </View>
        ) : (
          <View style={styles.stack} key="shops">
            <FadeIn>
              <Text style={styles.prompt}>Which shop is yours?</Text>
            </FadeIn>
            {DEMO_SHOPS.map((shop, i) => (
              <FadeIn key={shop.id} delay={60 * (i + 1)}>
                <ChoiceCard
                  icon="store"
                  title={shop.name}
                  description={shop.area}
                  onPress={() => void run(() => signInAsOwner(i))}
                  disabled={busy}
                  testID={`owner-shop-${i + 1}`}
                />
              </FadeIn>
            ))}
            <BigButton
              label="Back"
              icon="arrowLeft"
              variant="ghost"
              onPress={() => setPicking(false)}
              disabled={busy}
            />
          </View>
        )}

        {busy && !error ? (
          <View style={styles.busy}>
            <ActivityIndicator color={colors.primary} />
            <Text style={styles.info}>Signing in…</Text>
          </View>
        ) : null}
        {error ? (
          <View style={styles.errorBox} accessibilityRole="alert">
            <Icon name="alert" size={22} color={colors.danger} />
            <Text style={styles.error}>{error}</Text>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  root: { flexGrow: 1 },
  hero: {
    paddingBottom: space.xl + space.lg,
    paddingHorizontal: space.lg,
    borderBottomLeftRadius: 36,
    borderBottomRightRadius: 36,
    overflow: 'hidden',
    alignItems: 'center',
  },
  heroInner: { alignItems: 'center', gap: space.xs },
  blob: { position: 'absolute', borderRadius: ms(999), backgroundColor: 'rgba(255,255,255,0.10)' },
  blobA: { width: ms(260), height: ms(260), top: -90, right: -80 },
  blobB: {
    width: ms(180),
    height: ms(180),
    bottom: -70,
    left: -50,
    backgroundColor: 'rgba(216,246,255,0.18)',
  },
  logo: {
    width: ms(96),
    height: ms(96),
    borderRadius: ms(30),
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.sm,
    transform: [{ rotate: '-4deg' }],
  },
  title: {
    fontFamily: fonts.body,
    fontSize: ms(44),
    fontWeight: '900',
    color: '#FFFFFF',
    letterSpacing: -0.5,
  },
  tamil: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.92)',
  },
  sub: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: 'rgba(255,255,255,0.9)',
    marginTop: 2,
  },
  features: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: space.sm,
    marginTop: space.md,
  },
  feature: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: ms(12),
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
  },
  featureText: { fontFamily: fonts.body, color: '#FFFFFF', fontSize: ms(15), fontWeight: '800' },
  body: {
    alignItems: 'center',
    paddingHorizontal: space.lg,
    marginTop: -space.lg,
    gap: space.md,
  },
  stack: { width: '100%', maxWidth: 560, gap: space.md },
  prompt: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '900',
    color: colors.text,
    textAlign: 'center',
    backgroundColor: colors.bg,
    alignSelf: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    overflow: 'hidden',
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    minHeight: ms(104),
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardOff: { opacity: 0.5 },
  cardIcon: {
    width: ms(64),
    height: ms(64),
    borderRadius: ms(20),
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardText: { flex: 1, gap: 2 },
  cardTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.large - 2,
    fontWeight: '900',
    color: colors.text,
  },
  cardDesc: { fontFamily: fonts.body, fontSize: fontSize.small - 1, color: colors.textMuted },
  busy: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  info: { fontFamily: fonts.body, fontSize: fontSize.base, color: colors.textMuted },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
    maxWidth: 560,
  },
  error: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    color: colors.danger,
    fontWeight: '700',
    flexShrink: 1,
  },
  configBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.warnBg,
    borderWidth: 1,
    borderColor: colors.turmeric,
    width: '100%',
    maxWidth: 560,
  },
  configText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    color: colors.warn,
    fontWeight: '700',
    flexShrink: 1,
  },
});
