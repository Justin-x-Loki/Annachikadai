import { Stack } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { useSession } from '@/session';
import { BigButton, fontSize, space } from '@/ui';

export default function CustomerLayout() {
  const signOut = useSession((s) => s.signOut);

  return (
    <Stack
      screenOptions={{
        headerTitleStyle: { fontSize: fontSize.large, fontWeight: '800' },
        headerRight: () => (
          <View style={styles.right}>
            <BigButton label="Sign out" variant="secondary" onPress={() => void signOut()} style={styles.signOut} />
          </View>
        ),
      }}
    >
      <Stack.Screen name="index" options={{ title: 'Choose a shop' }} />
      <Stack.Screen name="shop/[shopId]" options={{ title: 'Shop' }} />
      <Stack.Screen name="order/[orderId]" options={{ title: 'Your order' }} />
    </Stack>
  );
}

const styles = StyleSheet.create({
  right: { paddingRight: space.md },
  signOut: { minHeight: 44, paddingVertical: space.xs },
});
