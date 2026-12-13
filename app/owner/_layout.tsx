import { router } from 'expo-router';
import { BottomTabBar, Tabs, type BottomTabBarProps } from 'expo-router/tabs';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { resolveOwnerLanguage, setUiLanguage, t as tr, useT, useUiLanguage } from '@/lib/i18n';
import { useShopStock } from '@/lib/realtime';
import { useBriefingStore } from '@/owner/briefingStore';
import { stopCatalogueRetry, useOwnerCatalogue } from '@/owner/catalogueStore';
import { CloseBillSheet } from '@/owner/CloseBillSheet';
import {
  OwnerDesktopDock,
  OwnerSidebar,
  OwnerTopBar,
  SECTION_WORD,
  type OwnerSection,
} from '@/owner/OwnerDesktop';
import { OwnerDock } from '@/owner/OwnerDock';
import { HandsFreeHost } from '@/owner/HandsFreeDock';
import { OwnerOnboarding } from '@/owner/Onboarding';
import { OwnerScanSheet } from '@/owner/OwnerScanSheet';
import { SetupFlow } from '@/owner/SetupFlowScreen';
import { useSetupFlow } from '@/owner/setupFlow';
import { useOwnerUi } from '@/owner/ownerUi';
import { VoiceConfirm } from '@/owner/VoiceConfirm';
import { setOwnerNavigator, setOwnerStockLevels, useOwnerVoice } from '@/owner/ownerVoice';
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
  ms,
} from '@/ui';
import { StopSpeakingButton } from '@/voice/StopSpeakingButton';

/** Tab name in the owner's language only (no double labels). */
function TabLabel({ section, focused }: { section: OwnerSection; focused: boolean }) {
  const t = useT();
  const color = focused ? colors.primaryDark : colors.textMuted;
  return (
    <View style={styles.label}>
      <Text style={[styles.labelText, { color }]} numberOfLines={1}>
        {t(SECTION_WORD[section])}
      </Text>
    </View>
  );
}
function tabLabel(section: OwnerSection) {
  // eslint-disable-next-line react/display-name
  return ({ focused }: { focused: boolean }) => <TabLabel section={section} focused={focused} />;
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

/** A new item / rate waiting for the owner, floating just above the dock on every tab. */
function VoiceConfirmHost() {
  const scanOpen = useOwnerUi((s) => s.scanOpen);
  const waiting = useOwnerVoice((s) => s.proposal !== null || s.priceConfirm !== null);
  if (scanOpen || !waiting) return null;
  return (
    <View pointerEvents="box-none" style={styles.confirmHost}>
      <View style={styles.confirmInner}>
        <VoiceConfirm />
      </View>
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
      <VoiceConfirmHost />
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
      <VoiceConfirmHost />
      <OwnerDock typed={false} />
      <BottomTabBar {...props} />
    </View>
  );
}

/** A rate saved on another device (Realtime). */
const rateChanged = (id: string, paise: number) => useOwnerCatalogue.getState().priceChanged(id, paise);

export default function OwnerLayout() {
  const shopId = useSession((s) => s.shop?.id ?? null);
  const shopName = useSession((s) => s.shop?.name ?? 'My shop');
  const area = useSession((s) => s.shop?.area);
  const shop = useSession((s) => s.shop);
  const lang = useUiLanguage();
  const t = useT();
  const { width } = useWindowDimensions();
  const desktop = width >= DESKTOP_MIN_WIDTH;
  const setupOpen = useSetupFlow((s) => s.open);

  // Shared by every tab and by the voice loop.
  const catalogueError = useOwnerCatalogue((s) => s.error);
  useEffect(() => {
    void useOwnerCatalogue.getState().load(shopId);
    return stopCatalogueRetry;
  }, [shopId]);
  useEffect(() => {
    if (catalogueError) showToast(tr('common.loadItemsFailed', { error: catalogueError }), 'error');
  }, [catalogueError]);
  // Screen, spoken replies and the briefing follow this device's language, else the shop's (0015).
  const ownerLang = resolveOwnerLanguage(shop);
  useEffect(() => {
    setUiLanguage(ownerLang);
    useBriefingStore.getState().setLang(ownerLang);
  }, [ownerLang]);
  const { levels } = useShopStock(shopId, rateChanged);
  useEffect(() => setOwnerStockLevels(levels), [levels]);
  useEffect(() => {
    setOwnerNavigator((to) => router.navigate(`/owner/${to}`));
    return () => setOwnerNavigator(null);
  }, []);
  useEffect(() => {
    void useToday.getState().load(shopId);
  }, [shopId]);

  if (shop && shop.settings_available && !shop.onboarded_at) {
    return <OwnerOnboarding initial={ownerLang} />;
  }
  // Easy setup (after the language screen, or Settings → Run setup again): skippable, full screen.
  if (setupOpen) return <SetupFlow />;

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
              <Tabs.Screen name="bills" />
              <Tabs.Screen name="supply" />
              <Tabs.Screen name="settings" />
            </Tabs>
          </View>
          <DesktopBottom />
        </View>
        <OwnerScanSheet />
        <HandsFreeHost />
        <StopSpeakingButton headerHeight={76} />
      </View>
    );
  }

  return (
    <>
      <Tabs
        tabBar={(props) => <OwnerBottom {...props} />}
        screenOptions={{
          title: shopName,
          // Leave room for the settings button; a long shop name wraps to two smaller lines.
          headerTitle: () => (
            <View style={{ maxWidth: Math.max(160, width - 100) }}>
              <HeaderTitle
                title={shopName}
                caption={area ? t('common.ownerArea', { area }) : t('common.owner')}
                captionLarge
                titleLines={2}
              />
            </View>
          ),
          headerBackground: HeaderBackground,
          headerTintColor: '#FFFFFF',
          headerStyle: styles.header,
          headerRight: () => (
            <View style={styles.right}>
              <IconButton
                icon="settings"
                label={t('common.settings')}
                large
                onPress={() => router.navigate('/owner/settings')}
                testID="header-settings"
              />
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
            tabBarLabel: tabLabel('counter'),
            tabBarAccessibilityLabel: t('nav.counter'),
            tabBarIcon: tabIcon('receipt'),
          }}
        />
        <Tabs.Screen
          name="orders"
          options={{
            tabBarLabel: tabLabel('orders'),
            tabBarAccessibilityLabel: t('nav.orders'),
            tabBarIcon: tabIcon('bag'),
          }}
        />
        <Tabs.Screen
          name="stock"
          options={{
            tabBarLabel: tabLabel('stock'),
            tabBarAccessibilityLabel: t('nav.stock'),
            tabBarIcon: tabIcon('box'),
          }}
        />
        <Tabs.Screen
          name="bills"
          options={{
            tabBarLabel: tabLabel('bills'),
            tabBarAccessibilityLabel: t('nav.bills'),
            tabBarIcon: tabIcon('bills'),
          }}
        />
        <Tabs.Screen
          name="supply"
          options={{
            tabBarLabel: tabLabel('supply'),
            tabBarAccessibilityLabel: t('nav.supply'),
            tabBarIcon: tabIcon('truck'),
          }}
        />
        {/* Settings: reached from the header gear, not a tab. Not `href: null`: expo-router sends a
          navigation to such a screen back to the first tab on phones. */}
        <Tabs.Screen
          name="settings"
          options={{
            title: t('title.settings'),
            tabBarButton: () => null,
            tabBarItemStyle: styles.hiddenTab,
          }}
        />
      </Tabs>
      <OwnerScanSheet />
      <HandsFreeHost />
      <StopSpeakingButton headerHeight={ms(84)} />
    </>
  );
}

const styles = StyleSheet.create({
  desktop: { flex: 1, flexDirection: 'row', backgroundColor: colors.bg },
  desktopMain: { flex: 1, minWidth: 0 },
  desktopScene: { flex: 1, zIndex: 0 },
  desktopBottom: { zIndex: 10 },
  header: { height: ms(84) },
  right: { paddingRight: space.md },
  bottom: { zIndex: 10, backgroundColor: colors.surface, ...shadow.lg },
  sheetHost: { position: 'absolute', left: 0, right: 0, bottom: '100%' },
  confirmHost: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: '100%',
    alignItems: 'center',
    zIndex: 5,
  },
  confirmInner: { width: '100%', maxWidth: 560, padding: space.sm },
  tabBar: {
    height: ms(80),
    paddingTop: 6,
    paddingBottom: 6,
    backgroundColor: colors.surface,
    borderTopWidth: 0,
  },
  // Tamil / Hindi glyphs are taller: a little more room under the icon.
  tabBarTall: { height: ms(88) },
  tabIconSlot: { minHeight: ms(32) },
  hiddenTab: { display: 'none' },
  label: { alignItems: 'center' },
  labelText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    lineHeight: ms(26),
    fontWeight: '800',
  },
  tabIcon: {
    width: ms(56),
    height: ms(32),
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabIconOn: { backgroundColor: colors.surfaceVariant },
});
