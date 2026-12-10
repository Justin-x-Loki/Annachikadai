import { router } from 'expo-router';
import { BottomTabBar, Tabs, type BottomTabBarProps } from 'expo-router/tabs';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { Language } from '@shared/contracts/types.ts';

import { useShopStock } from '@/lib/realtime';
import { useOwnerCatalogue } from '@/owner/catalogueStore';
import { CloseBillSheet } from '@/owner/CloseBillSheet';
import {
  OwnerDesktopDock,
  OwnerSidebar,
  OwnerTopBar,
  SECTION_WORDS,
  type OwnerSection,
} from '@/owner/OwnerDesktop';
import { OwnerDock } from '@/owner/OwnerDock';
import { setOwnerNavigator, setOwnerStockLevels } from '@/owner/ownerVoice';
import { useToday } from '@/owner/todayStore';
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
  radius,
  shadow,
  showToast,
  space,
  type IconName,
} from '@/ui';

/** Plain tab names; the shop's first language on top when it is Tamil or Hindi. */
function tabLabel(key: OwnerSection, lang: Language) {
  // eslint-disable-next-line react/display-name
  return ({ focused }: { focused: boolean }) => {
    const color = focused ? colors.primaryDark : colors.textMuted;
    return (
      <View style={styles.label}>
        {lang !== 'en' ? (
          <Text style={[styles.labelNative, { color }]}>{SECTION_WORDS[key][lang]}</Text>
        ) : null}
        <Text style={[styles.labelEn, { color }]}>{SECTION_WORDS[key].en}</Text>
      </View>
    );
  };
}

function tabIcon(name: IconName) {
  // eslint-disable-next-line react/display-name
  return ({ focused }: { focused: boolean }) => (
    <View style={[styles.tabIcon, focused && styles.tabIconOn]}>
      <Icon
        name={name}
        size={24}
        color={focused ? colors.primaryDark : colors.textMuted}
        strokeWidth={focused ? 2.75 : 2.25}
      />
    </View>
  );
}

/** Desktop: the close sheet grows upward over the main column, above the voice dock. */
function DesktopBottom() {
  const { height } = useWindowDimensions();
  const [own, setOwn] = useState(0);
  return (
    <View style={styles.desktopBottom} onLayout={(e) => setOwn(e.nativeEvent.layout.height)}>
      <View
        pointerEvents="box-none"
        style={[styles.sheetHost, { height: Math.max(0, height - own) }]}
      >
        <CloseBillSheet inline />
      </View>
      <OwnerDesktopDock />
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
      <View
        pointerEvents="box-none"
        style={[styles.sheetHost, { height: Math.max(0, height - own) }]}
      >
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
  const desktop = width >= DESKTOP_MIN_WIDTH;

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
  useEffect(() => {
    void useToday.getState().load(shopId);
  }, [shopId]);

  if (desktop) {
    return (
      <View style={styles.desktop}>
        <OwnerSidebar />
        <View style={styles.desktopMain}>
          <OwnerTopBar />
          <View style={styles.desktopScene}>
            <Tabs
              tabBar={() => null}
              screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.bg } }}
            >
              <Tabs.Screen name="index" options={{ href: null }} />
              <Tabs.Screen name="counter" />
              <Tabs.Screen name="orders" />
              <Tabs.Screen name="stock" />
            </Tabs>
          </View>
          <DesktopBottom />
        </View>
      </View>
    );
  }

  return (
    <Tabs
      tabBar={(props) => <OwnerBottom {...props} />}
      screenOptions={{
        title: shopName,
        // Leave room for the sign-out button so a long shop name truncates instead of running under it.
        headerTitle: () => (
          <View style={{ maxWidth: Math.max(160, width - 110) }}>
            <HeaderTitle
              title={shopName}
              caption={area ? `Owner · ${area}` : 'Owner'}
              captionLarge
            />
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
        tabBarActiveTintColor: colors.primaryDark,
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
        options={{
          tabBarLabel: tabLabel('counter', lang),
          tabBarAccessibilityLabel: 'Bill',
          tabBarIcon: tabIcon('receipt'),
        }}
      />
      <Tabs.Screen
        name="orders"
        options={{
          tabBarLabel: tabLabel('orders', lang),
          tabBarAccessibilityLabel: 'Orders',
          tabBarIcon: tabIcon('bag'),
        }}
      />
      <Tabs.Screen
        name="stock"
        options={{
          tabBarLabel: tabLabel('stock', lang),
          tabBarAccessibilityLabel: 'Stock',
          tabBarIcon: tabIcon('box'),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  desktop: { flex: 1, flexDirection: 'row', backgroundColor: colors.bg },
  desktopMain: { flex: 1, minWidth: 0 },
  desktopScene: { flex: 1, zIndex: 0 },
  desktopBottom: { zIndex: 10 },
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
  labelNative: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    lineHeight: 24,
    fontWeight: '800',
  },
  labelEn: { fontFamily: fonts.body, fontSize: fontSize.small, lineHeight: 22, fontWeight: '800' },
  tabIcon: {
    width: 56,
    height: 32,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabIconOn: { backgroundColor: colors.surfaceVariant },
});
