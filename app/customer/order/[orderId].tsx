import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { colors, fontSize, space } from '@/ui';

// Placeholder: the real order status screen is Wave 2E.
export default function OrderScreen() {
  const { orderId } = useLocalSearchParams<{ orderId: string }>();
  return (
    <View style={styles.root}>
      <Text style={styles.title}>Order — Wave 2E</Text>
      <Text style={styles.text} testID="order-id">
        {orderId}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.lg, gap: space.md, backgroundColor: colors.bg },
  title: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  text: { fontSize: fontSize.base, color: colors.text },
});
