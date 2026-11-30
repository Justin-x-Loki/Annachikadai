import { StyleSheet, Text, View } from 'react-native';

import { BillBadge, colors, fontSize, MoneyText, space } from '@/ui';

// Placeholder: the owner orders inbox is Wave 2E.
export default function Orders() {
  return (
    <View style={styles.root}>
      <Text style={styles.title}>Orders — Wave 2E</Text>
      <View style={styles.row}>
        <BillBadge billNo={3} active />
        <MoneyText paise={123450} total />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.lg, gap: space.md, backgroundColor: colors.bg },
  title: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
});
