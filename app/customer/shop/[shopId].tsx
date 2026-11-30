import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { getCatalogue, getShop } from '@/lib/db';
import { colors, fontSize, space } from '@/ui';

// Placeholder: the real shop/catalogue screen is Wave 2.
export default function ShopScreen() {
  const { shopId } = useLocalSearchParams<{ shopId: string }>();
  const [info, setInfo] = useState<string>('Loading…');

  useEffect(() => {
    let cancelled = false;
    Promise.all([getShop(shopId), getCatalogue(shopId)])
      .then(([shop, items]) => !cancelled && setInfo(`${shop?.name ?? 'Unknown shop'}: ${items.length} items`))
      .catch(() => !cancelled && setInfo('Could not load this shop.'));
    return () => {
      cancelled = true;
    };
  }, [shopId]);

  return (
    <View style={styles.root}>
      <Text style={styles.title}>Shop — Wave 2</Text>
      <Text style={styles.text} testID="shop-id">
        {shopId}
      </Text>
      <Text style={styles.text} testID="catalogue-count">
        {info}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.lg, gap: space.md, backgroundColor: colors.bg },
  title: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  text: { fontSize: fontSize.base, color: colors.text },
});
