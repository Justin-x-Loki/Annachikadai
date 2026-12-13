import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { Shop } from '@shared/contracts/types.ts';

import { listShops } from '@/lib/db';
import {
  colors,
  EmptyState,
  FadeIn,
  fontSize,
  Icon,
  PressableScale,
  radius,
  shadow,
  space,
  fonts,
  LanguageButtons,
  ms,
} from '@/ui';
import { saveCustomerLanguage, t as tr, useT, useUiLanguage } from '@/lib/i18n';

const TINTS = [
  { fg: '#D9480F', bg: '#FFE8D6' },
  { fg: '#2B8A3E', bg: '#E3F5E6' },
  { fg: '#1971C2', bg: '#E1EFFC' },
  { fg: '#7048E8', bg: '#EEEAFD' },
  { fg: '#C2255C', bg: '#FCE4EC' },
];

export default function ShopPicker() {
  const [shops, setShops] = useState<Shop[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = useT();
  const lang = useUiLanguage();

  useEffect(() => {
    let cancelled = false;
    listShops()
      .then((s) => !cancelled && setShops(s))
      .catch(
        () =>
          !cancelled && setError(tr('cust.shopsFailed')),
      );
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.root}>
      <FadeIn>
        <Text style={styles.title}>{t('cust.whichShop')}</Text>
        <Text style={styles.sub}>{t('cust.intro')}</Text>
        <View style={styles.langRow} testID="customer-language">
          <LanguageButtons value={lang} onChange={saveCustomerLanguage} compact speak={false} />
        </View>
      </FadeIn>
      {error ? <EmptyState icon="alert" title={t('cust.shopsFailedTitle')} hint={error} /> : null}
      {!shops && !error ? (
        <ActivityIndicator size="large" color={colors.primary} style={styles.spinner} />
      ) : null}
      {shops?.length === 0 ? <EmptyState icon="store" title={t('cust.noShops')} /> : null}
      {shops?.map((s, i) => {
        const tint = TINTS[i % TINTS.length]!;
        return (
          <FadeIn key={s.id} delay={60 * i}>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={`${s.name}, ${s.area}`}
              testID={`shop-${s.id}`}
              onPress={() =>
                router.push({ pathname: '/customer/shop/[shopId]', params: { shopId: s.id } })
              }
              style={[styles.card, shadow.md]}
            >
              <View style={[styles.icon, { backgroundColor: tint.bg }]}>
                <Icon name="store" size={34} color={tint.fg} />
              </View>
              <View style={styles.text}>
                <Text style={styles.name}>{s.name}</Text>
                <View style={styles.areaRow}>
                  <Icon name="mapPin" size={16} color={colors.textMuted} />
                  <Text style={styles.area}>{s.area}</Text>
                </View>
              </View>
              <View style={styles.go}>
                <Icon name="chevronRight" size={24} color="#FFFFFF" strokeWidth={3} />
              </View>
            </PressableScale>
          </FadeIn>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  langRow: { marginTop: space.sm },
  screen: { flex: 1, backgroundColor: colors.bg },
  root: {
    padding: space.lg,
    gap: space.md,
    flexGrow: 1,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  title: {
    fontFamily: fonts.body,
    fontSize: fontSize.title,
    fontWeight: '900',
    color: colors.text,
  },
  sub: { fontFamily: fonts.body, fontSize: fontSize.small, color: colors.textMuted, marginTop: 2 },
  spinner: { marginTop: space.xl },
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
  icon: { width: ms(64), height: ms(64), borderRadius: ms(20), alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 4 },
  name: {
    fontFamily: fonts.body,
    fontSize: fontSize.large - 2,
    fontWeight: '900',
    color: colors.text,
  },
  areaRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  area: {
    fontFamily: fonts.body,
    fontSize: fontSize.small - 1,
    color: colors.textMuted,
    fontWeight: '600',
  },
  go: {
    width: ms(44),
    height: ms(44),
    borderRadius: ms(22),
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
