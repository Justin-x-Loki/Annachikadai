import { router, Stack } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';

import { useSession } from '@/session';
import { colors, HeaderBackground, HeaderTitle, IconButton, space, fonts, ms } from '@/ui';
import { resolveCustomerLanguage, setUiLanguage, useT } from '@/lib/i18n';
import { StopSpeakingButton } from '@/voice/StopSpeakingButton';

export default function CustomerLayout() {
  const signOut = useSession((s) => s.signOut);
  const t = useT();
  // The stored choice, else English until a shop is opened (the shop screen uses its first language).
  useEffect(() => setUiLanguage(resolveCustomerLanguage(null)), []);

  return (
    <>
      <Stack
        screenOptions={{
          headerBackground: HeaderBackground,
          headerTintColor: '#FFFFFF',
          headerTitleStyle: styles.title,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.bg },
          headerRight: () => (
            <View style={styles.right}>
              <IconButton
                icon="settings"
                label={t('common.settings')}
                onPress={() => router.navigate('/customer/settings')}
                testID="customer-header-settings"
              />
              <IconButton
                icon="logout"
                label={t('common.signOut')}
                onPress={() => void signOut()}
              />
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
        <Stack.Screen
          name="settings"
          options={{
            title: t('title.settings'),
            // Always offer a way back, even after a reload on /customer/settings (no history).
            headerBackVisible: false,
            headerLeft: () => (
              <View style={styles.left}>
                <IconButton
                  icon="arrowLeft"
                  label={t('common.back')}
                  onPress={() => (router.canGoBack() ? router.back() : router.replace('/customer'))}
                  testID="customer-settings-back"
                />
              </View>
            ),
          }}
        />
      </Stack>
      <StopSpeakingButton headerHeight={64} />
    </>
  );
}

const styles = StyleSheet.create({
  left: { paddingLeft: space.sm, paddingRight: space.sm },
  right: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingRight: space.md },
  title: { fontFamily: fonts.body, fontSize: ms(24), fontWeight: '900', color: '#FFFFFF' },
});
