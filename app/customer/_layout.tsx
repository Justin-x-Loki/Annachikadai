import { Stack } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { useSession } from '@/session';
import { colors, HeaderBackground, HeaderTitle, IconButton, space, fonts } from '@/ui';

export default function CustomerLayout() {
  const signOut = useSession((s) => s.signOut);

  return (
    <Stack
      screenOptions={{
        headerBackground: HeaderBackground,
        headerTintColor: '#FFFFFF',
        headerTitleStyle: styles.title,
        headerShadowVisible: false,
        contentStyle: { backgroundColor: colors.bg },
        headerRight: () => (
          <View style={styles.right}>
            <IconButton icon="logout" label="Sign out" onPress={() => void signOut()} />
          </View>
        ),
      }}
    >
      <Stack.Screen
        name="index"
        options={{
          title: 'Choose a shop',
          headerTitle: () => (
            <HeaderTitle title="Annachikadai" caption="Shops near you" icon="mapPin" />
          ),
        }}
      />
      <Stack.Screen name="shop/[shopId]" options={{ title: 'Shop' }} />
      <Stack.Screen name="order/[orderId]" options={{ title: 'Your order' }} />
    </Stack>
  );
}

const styles = StyleSheet.create({
  right: { paddingRight: space.md },
  title: { fontFamily: fonts.body, fontSize: 24, fontWeight: '900', color: '#FFFFFF' },
});
