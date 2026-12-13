// Distributor screens (distributor mode, migration 0023): Orders (the inbox of every shop it serves)
// and Box (every transaction by its SO- id). Same header and colours as the owner screens; a
// sidebar on wide windows.
import { router, Tabs, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { type MsgKey, resolveCustomerLanguage, setUiLanguage, useT } from '@/lib/i18n';
import { useDistributorShops } from '@/distributor/distributorStore';
import { useSession } from '@/session';
import {
  colors,
  DESKTOP_MIN_WIDTH,
  fonts,
  fontSize,
  HeaderBackground,
  HeaderTitle,
  Icon,
  IconButton,
  PressableScale,
  radius,
  space,
  type IconName,
  ms,
} from '@/ui';

const SECTIONS: { name: 'orders' | 'box'; word: MsgKey; icon: IconName }[] = [
  { name: 'orders', word: 'dist.navOrders', icon: 'inbox' },
  { name: 'box', word: 'dist.navBox', icon: 'bills' },
];

function tabIcon(name: IconName) {
  // eslint-disable-next-line react/display-name
  return ({ focused }: { focused: boolean }) => (
    <Icon name={name} size={24} color={focused ? colors.primaryDark : colors.textMuted} strokeWidth={focused ? 2.75 : 2.25} />
  );
}

function Sidebar() {
  const t = useT();
  const path = usePathname();
  const name = useSession((s) => s.distributor?.name ?? '');
  const area = useSession((s) => s.distributor?.area ?? '');
  const signOut = useSession((s) => s.signOut);
  return (
    <View style={styles.sidebar} testID="distributor-sidebar">
      <View style={styles.brand}>
        <View style={styles.brandTile}>
          <Icon name="truck" size={24} color={colors.onPrimary} strokeWidth={2.25} />
        </View>
        <View style={styles.flex}>
          <Text style={styles.brandName} numberOfLines={3}>
            {name}
          </Text>
          <Text style={styles.brandCaption}>{`${t('dist.role')} · ${area}`}</Text>
        </View>
      </View>
      {SECTIONS.map((s) => {
        const on = path.startsWith(`/distributor/${s.name}`);
        return (
          <PressableScale
            key={s.name}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => router.navigate(`/distributor/${s.name}`)}
            style={[styles.navItem, on && styles.navItemOn]}
            testID={`dist-nav-${s.name}`}
          >
            <Icon name={s.icon} size={24} color={on ? colors.primaryDark : colors.textMuted} />
            <Text style={[styles.navText, on && styles.navTextOn]}>{t(s.word)}</Text>
          </PressableScale>
        );
      })}
      <View style={styles.flex} />
      <PressableScale accessibilityRole="button" onPress={() => void signOut()} style={styles.navItem} testID="dist-sign-out">
        <Icon name="logout" size={24} color={colors.textMuted} />
        <Text style={styles.navText}>{t('common.signOut')}</Text>
      </PressableScale>
    </View>
  );
}

export default function DistributorLayout() {
  const t = useT();
  const { width } = useWindowDimensions();
  const desktop = width >= DESKTOP_MIN_WIDTH;
  const distributorId = useSession((s) => s.distributor?.id ?? null);
  const name = useSession((s) => s.distributor?.name ?? '');
  const area = useSession((s) => s.distributor?.area ?? '');
  const signOut = useSession((s) => s.signOut);

  // This device's stored language choice (shared with the customer screens), else English.
  useEffect(() => setUiLanguage(resolveCustomerLanguage(null)), []);
  useEffect(() => {
    void useDistributorShops.getState().load(distributorId);
  }, [distributorId]);

  const tabs = (
    <Tabs
      tabBar={desktop ? () => null : undefined}
      screenOptions={{
        headerShown: !desktop,
        headerBackground: HeaderBackground,
        headerTintColor: '#FFFFFF',
        headerStyle: styles.header,
        headerTitle: () => <HeaderTitle title={name} caption={`${t('dist.role')} · ${area}`} captionLarge titleLines={2} />,
        headerRight: () => (
          <View style={styles.right}>
            <IconButton icon="logout" label={t('common.signOut')} large onPress={() => void signOut()} testID="dist-header-sign-out" />
          </View>
        ),
        sceneStyle: { backgroundColor: colors.bg },
        tabBarActiveTintColor: colors.primaryDark,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: styles.tabBar,
        tabBarLabelStyle: styles.tabLabel,
      }}
    >
      <Tabs.Screen name="index" options={{ href: null }} />
      <Tabs.Screen name="orders" options={{ title: t('dist.navOrders'), tabBarIcon: tabIcon('inbox') }} />
      <Tabs.Screen name="box" options={{ title: t('dist.navBox'), tabBarIcon: tabIcon('bills') }} />
    </Tabs>
  );

  if (!desktop) return tabs;
  return (
    <View style={styles.desktop}>
      <Sidebar />
      <View style={styles.flex}>{tabs}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  desktop: { flex: 1, flexDirection: 'row', backgroundColor: colors.bg },
  flex: { flex: 1, minWidth: 0 },
  header: { height: ms(84) },
  right: { paddingRight: space.md },
  tabBar: { height: ms(72), paddingTop: 6, paddingBottom: 6, backgroundColor: colors.surface, borderTopWidth: 0 },
  tabLabel: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800' },
  sidebar: { width: 280, padding: space.lg, gap: space.sm, backgroundColor: colors.surface, borderRightWidth: 1, borderRightColor: colors.border },
  brand: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.lg },
  brandTile: { width: ms(48), height: ms(48), borderRadius: radius.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  brandName: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '900', color: colors.text },
  brandCaption: { fontFamily: fonts.body, fontSize: fontSize.small, color: colors.textMuted },
  navItem: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: ms(52), paddingHorizontal: space.md, borderRadius: radius.md },
  navItemOn: { backgroundColor: colors.surfaceVariant },
  navText: { fontFamily: fonts.body, fontSize: fontSize.base - 2, fontWeight: '700', color: colors.textMuted },
  navTextOn: { color: colors.primaryDark, fontWeight: '900' },
});
