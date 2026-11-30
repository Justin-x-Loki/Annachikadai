import { Tabs } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { useSession } from '@/session';
import { BigButton, colors, fontSize, space } from '@/ui';

export default function OwnerLayout() {
  const shopName = useSession((s) => s.shop?.name ?? 'My shop');
  const signOut = useSession((s) => s.signOut);

  return (
    <Tabs
      screenOptions={{
        title: shopName,
        headerTitleStyle: { fontSize: fontSize.large, fontWeight: '800' },
        headerRight: () => (
          <View style={styles.right}>
            <BigButton label="Sign out" variant="secondary" onPress={() => void signOut()} style={styles.signOut} />
          </View>
        ),
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarLabelStyle: { fontSize: fontSize.large, fontWeight: '700' },
        tabBarLabelPosition: 'beside-icon',
        tabBarIcon: () => null,
        tabBarStyle: { height: 72 },
      }}
    >
      {/* `/owner` (where the role guard lands) redirects to the Counter; hidden from the tab bar. */}
      <Tabs.Screen name="index" options={{ href: null }} />
      <Tabs.Screen name="counter" options={{ tabBarLabel: 'Counter' }} />
      <Tabs.Screen name="orders" options={{ tabBarLabel: 'Orders' }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  right: { paddingRight: space.md },
  signOut: { minHeight: 44, paddingVertical: space.xs },
});
