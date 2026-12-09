import { router } from 'expo-router';
import { BottomTabBar, Tabs, type BottomTabBarProps } from 'expo-router/tabs';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { Language } from '@shared/contracts/types.ts';

import { useShopStock } from '@/lib/realtime';
import { useOwnerCatalogue } from '@/owner/catalogueStore';
import { CloseBillSheet } from '@/owner/CloseBillSheet';
import { OwnerDock } from '@/owner/OwnerDock';
import { setOwnerNavigator, setOwnerStockLevels } from '@/owner/ownerVoice';
import { useSession } from '@/session';
import { colors, fontSize, HeaderBackground, HeaderTitle, Icon, IconButton, shadow, showToast, space, type IconName } from '@/ui';

type TabKey = 'bill' | 'orders' | 'stock';
/** Plain tab names; the shop's first language on top when it is Tamil or Hindi. */
const TAB_WORDS: Record<TabKey, Record<Language, string>> = {
  bill: { en: 'Bill', ta: 'பில்', hi: 'बिल' },
  orders: { en: 'Orders', ta: 'ஆர்டர்', hi: 'ऑर्डर' },
  stock: { en: 'Stock', ta: 'ஸ்டாக்', hi: 'स्टॉक' },
};

function tabLabel(key: TabKey, lang: Language) {
  // eslint-disable-next-line react/display-name
  return ({ focused }: { focused: boolean }) => {
    const color = focused ? colors.primary : colors.textMuted;
    return (
      <View style={styles.label}>
        {lang !== 'en' ? <Text style={[styles.labelNative, { color }]}>{TAB_WORDS[key][lang]}</Text> : null}
        <Text style={[styles.labelEn, { color }]}>{TAB_WORDS[key].en}</Text>
      </View>
    );
  };
}

function tabIcon(name: IconName) {
  // eslint-disable-next-line react/display-name
  return ({ focused }: { focused: boolean }) => (
    <View style={[styles.tabIcon, focused && styles.tabIconOn]}>
      <Icon name={name} size={24} color={focused ? colors.primary : colors.textMuted} strokeWidth={focused ? 2.75 : 2.25} />
    </View>
  );
}

/**
 * Bottom of every owner tab: the close sheet (as an overlay that grows upward over the screen),
 * the one talk dock, then the tab bar. The sheet never covers the dock, so "cash" can be spoken
 * while the QR is up.
 */
function OwnerBottom(props: BottomTabBarProps) {
  const { height } = useWindowDimensions();
  const [own, setOwn] = useState(0);
  return (
    <View style={styles.bottom} onLayout={(e) => setOwn(e.nativeEvent.layout.height)}>
      <View pointerEvents="box-none" style={[styles.sheetHost, { height: Math.max(0, height - own) }]}>
        <CloseBillSheet inline />
      </View>
      <OwnerDock typed={false} />
      <BottomTabBar {...props} />
    </View>
  );
}

export default function OwnerLayout() {
  const shopId = useSession((s) => s.shop?.id ?? null);
  const shopName = useSession((s) => s.shop?.name ?? 'My shop');
  const area = useSession((s) => s.shop?.area);
  const signOut = useSession((s) => s.signOut);
  const lang: Language = useSession((s) => s.shop?.languages[0]) ?? 'en';
  const { width } = useWindowDimensions();

  // Shared by every tab and by the voice loop.
  const catalogueError = useOwnerCatalogue((s) => s.error);
  useEffect(() => {
    void useOwnerCatalogue.getState().load(shopId);
  }, [shopId]);
  useEffect(() => {
    if (catalogueError) showToast(`Could not load items: ${catalogueError}`, 'error');
  }, [catalogueError]);
  const { levels } = useShopStock(shopId);
  useEffect(() => setOwnerStockLevels(levels), [levels]);
  useEffect(() => {
    setOwnerNavigator((to) => router.navigate(`/owner/${to}`));
    return () => setOwnerNavigator(null);
  }, []);

  return (
    <Tabs
      tabBar={(props) => <OwnerBottom {...props} />}
      screenOptions={{
        title: shopName,
        // Leave room for the sign-out button so a long shop name truncates instead of running under it.
        headerTitle: () => (
          <View style={{ maxWidth: Math.max(160, width - 110) }}>
            <HeaderTitle title={shopName} caption={area ? `Owner · ${area}` : 'Owner'} captionLarge />
          </View>
        ),
        headerBackground: HeaderBackground,
        headerTintColor: '#FFFFFF',
        headerStyle: styles.header,
        headerRight: () => (
          <View style={styles.right}>
            <IconButton icon="logout" label="Sign out" large onPress={() => void signOut()} />
          </View>
        ),
        sceneStyle: { backgroundColor: colors.bg },
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarLabelPosition: 'below-icon',
        tabBarStyle: [styles.tabBar, lang !== 'en' && styles.tabBarTall],
        tabBarIconStyle: styles.tabIconSlot,
      }}
    >
      {/* `/owner` (where the role guard lands) redirects to the Counter; hidden from the tab bar. */}
      <Tabs.Screen name="index" options={{ href: null }} />
      <Tabs.Screen
        name="counter"
        options={{ tabBarLabel: tabLabel('bill', lang), tabBarAccessibilityLabel: 'Bill', tabBarIcon: tabIcon('receipt') }}
      />
      <Tabs.Screen
        name="orders"
        options={{ tabBarLabel: tabLabel('orders', lang), tabBarAccessibilityLabel: 'Orders', tabBarIcon: tabIcon('inbox') }}
      />
      <Tabs.Screen
        name="stock"
        options={{ tabBarLabel: tabLabel('stock', lang), tabBarAccessibilityLabel: 'Stock', tabBarIcon: tabIcon('box') }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  header: { height: 76 },
  right: { paddingRight: space.md },
  bottom: { zIndex: 10, backgroundColor: colors.surface, ...shadow.lg },
  sheetHost: { position: 'absolute', left: 0, right: 0, bottom: '100%' },
  tabBar: {
    height: 80,
    paddingTop: 6,
    paddingBottom: 6,
    backgroundColor: colors.surface,
    borderTopWidth: 0,
  },
  tabBarTall: { height: 100 },
  tabIconSlot: { minHeight: 32 },
  label: { alignItems: 'center' },
  labelNative: { fontSize: fontSize.small, lineHeight: 24, fontWeight: '800' },
  labelEn: { fontSize: fontSize.small, lineHeight: 22, fontWeight: '800' },
  tabIcon: { width: 44, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  tabIconOn: { backgroundColor: colors.primarySoft },
});
