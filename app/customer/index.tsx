import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text } from 'react-native';

import type { Shop } from '@shared/contracts/types.ts';

import { listShops } from '@/lib/db';
import { BigButton, colors, fontSize, space } from '@/ui';

export default function ShopPicker() {
  const [shops, setShops] = useState<Shop[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listShops()
      .then((s) => !cancelled && setShops(s))
      .catch(() => !cancelled && setError('Could not load shops. Please check your internet and try again.'));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ScrollView contentContainerStyle={styles.root}>
      <Text style={styles.title}>Which shop?</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!shops && !error ? <ActivityIndicator size="large" color={colors.primary} /> : null}
      {shops?.map((s) => (
        <BigButton
          key={s.id}
          label={`${s.name} · ${s.area}`}
          testID={`shop-${s.id}`}
          onPress={() => router.push({ pathname: '/customer/shop/[shopId]', params: { shopId: s.id } })}
          style={styles.btn}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { padding: space.lg, gap: space.md, backgroundColor: colors.bg, flexGrow: 1 },
  title: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  btn: { minHeight: 96 },
  error: { fontSize: fontSize.base, color: colors.danger, fontWeight: '700' },
});
