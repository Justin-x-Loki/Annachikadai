import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';

import { useSession } from '@/session';
import { colors, HeaderBackground, HeaderTitle, IconButton, space, fonts } from '@/ui';
import { resolveCustomerLanguage, setUiLanguage, useT } from '@/lib/i18n';

export default function CustomerLayout() {
  const signOut = useSession((s) => s.signOut);
  const t = useT();
  // The stored choice, else English until a shop is opened (the shop screen uses its first language).
  useEffect(() => setUiLanguage(resolveCustomerLanguage(null)), []);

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
            <IconButton icon="logout" label={t('common.signOut')} onPress={() => void signOut()} />
          </View>
        ),
      }}
    >
      <Stack.Screen
        name="index"
        options={{
          title: t('cust.chooseShop'),
          headerTitle: () => (
            <HeaderTitle title="Annachikadai" caption={t('cust.nearYou')} icon="mapPin" />
          ),
        }}
      />
      <Stack.Screen name="shop/[shopId]" options={{ title: t('cust.shop') }} />
      <Stack.Screen name="order/[orderId]" options={{ title: t('cust.yourOrder') }} />
    </Stack>
  );
}

const styles = StyleSheet.create({
  right: { paddingRight: space.md },
  title: { fontFamily: fonts.body, fontSize: 24, fontWeight: '900', color: '#FFFFFF' },
});
