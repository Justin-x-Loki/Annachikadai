import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { BillNo } from '@shared/contracts/types.ts';

import { BillBadge, colors, fontSize, LineItemRow, MoneyText, space } from '@/ui';

const BILLS: BillNo[] = [1, 2, 3, 4, 5];

// Placeholder: the real counter screen is Wave 2B.
export default function Counter() {
  const [active, setActive] = useState<BillNo>(1);
  return (
    <View style={styles.root}>
      <Text style={styles.title}>Counter — Wave 2B</Text>
      <View style={styles.badges}>
        {BILLS.map((n) => (
          <BillBadge key={n} billNo={n} active={n === active} onPress={() => setActive(n)} />
        ))}
      </View>
      <LineItemRow name="Fortune Sunflower Oil 1 L" qty={2} unit="pcs" ratePaise={14500} amountPaise={29000} />
      <LineItemRow name="Surf Excel (check)" qty={1} unit="pcs" ratePaise={12000} amountPaise={12000} uncertain />
      <MoneyText paise={4100000 + 0} total />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.lg, gap: space.md, backgroundColor: colors.bg },
  title: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  badges: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
});
