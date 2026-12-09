import { Tabs } from 'expo-router';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { useSession } from '@/session';
import { colors, HeaderBackground, HeaderTitle, Icon, IconButton, shadow, space, type IconName } from '@/ui';

function tabIcon(name: IconName) {
  // eslint-disable-next-line react/display-name
  return ({ focused }: { focused: boolean }) => (
    <View style={[styles.tabIcon, focused && styles.tabIconOn]}>
      <Icon name={name} size={24} color={focused ? colors.primary : colors.textMuted} strokeWidth={focused ? 2.75 : 2.25} />
    </View>
  );
}

export default function OwnerLayout() {
  const shopName = useSession((s) => s.shop?.name ?? 'My shop');
  const area = useSession((s) => s.shop?.area);
  const signOut = useSession((s) => s.signOut);
  // Three tabs do not fit beside their icons on a phone: stack the label under the icon there.
  const narrow = useWindowDimensions().width < 560;

  return (
    <Tabs
      screenOptions={{
        title: shopName,
        headerTitle: () => <HeaderTitle title={shopName} caption={area ? `Owner · ${area}` : 'Owner'} />,
        headerBackground: HeaderBackground,
        headerTintColor: '#FFFFFF',
        headerStyle: styles.header,
        headerRight: () => (
          <View style={styles.right}>
            <IconButton icon="logout" label="Sign out" onPress={() => void signOut()} />
          </View>
        ),
        sceneStyle: { backgroundColor: colors.bg },
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarLabelStyle: narrow ? styles.tabLabelNarrow : styles.tabLabel,
        tabBarLabelPosition: narrow ? 'below-icon' : 'beside-icon',
        tabBarStyle: [styles.tabBar, shadow.lg],
      }}
    >
      {/* `/owner` (where the role guard lands) redirects to the Counter; hidden from the tab bar. */}
      <Tabs.Screen name="index" options={{ href: null }} />
      <Tabs.Screen name="counter" options={{ tabBarLabel: 'Counter', tabBarIcon: tabIcon('receipt') }} />
      <Tabs.Screen name="orders" options={{ tabBarLabel: 'Orders', tabBarIcon: tabIcon('inbox') }} />
      <Tabs.Screen name="stock" options={{ tabBarLabel: 'Stock', tabBarIcon: tabIcon('box') }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  header: { height: 76 },
  right: { paddingRight: space.md },
  tabBar: {
    height: 76,
    paddingTop: 8,
    paddingBottom: 8,
    backgroundColor: colors.surface,
    borderTopWidth: 0,
  },
  tabLabel: { fontSize: 22, fontWeight: '800', marginLeft: 6 },
  tabLabelNarrow: { fontSize: 15, fontWeight: '800' },
  tabIcon: { width: 44, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  tabIconOn: { backgroundColor: colors.primarySoft },
});
