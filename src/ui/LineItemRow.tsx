import { StyleSheet, Text, View } from 'react-native';

import type { Unit } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { colors, fontSize, space } from './theme';

export interface LineItemRowProps {
  name: string;
  qty: number;
  unit: Unit;
  ratePaise: number;
  amountPaise: number;
  /** Low-confidence match: shown with a "?" badge, dashed border and "Check" label. */
  uncertain?: boolean;
  testID?: string;
}

export function LineItemRow({ name, qty, unit, ratePaise, amountPaise, uncertain = false, testID }: LineItemRowProps) {
  return (
    <View
      testID={testID}
      accessibilityLabel={`${name}, ${qty} ${unit}${uncertain ? ', please check' : ''}`}
      style={[styles.row, uncertain ? styles.uncertain : styles.certain]}
    >
      <View style={styles.main}>
        <View style={styles.nameRow}>
          {uncertain ? (
            <View style={styles.q}>
              <Text style={styles.qText}>?</Text>
            </View>
          ) : null}
          <Text style={styles.name}>{name}</Text>
        </View>
        <Text style={styles.sub}>
          {qty} {unit} × {formatINR(ratePaise)}
          {uncertain ? '  ·  Check' : ''}
        </Text>
      </View>
      <Text style={styles.amount}>{formatINR(amountPaise)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: space.md,
    borderRadius: 12,
    gap: space.md,
    minHeight: 72,
  },
  certain: { backgroundColor: colors.surface, borderWidth: 2, borderColor: 'transparent' },
  uncertain: { backgroundColor: colors.warnBg, borderWidth: 3, borderColor: colors.warn, borderStyle: 'dashed' },
  main: { flex: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  name: { fontSize: fontSize.base, fontWeight: '700', color: colors.text, flexShrink: 1 },
  sub: { fontSize: fontSize.small, color: colors.textMuted, marginTop: 2 },
  amount: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  q: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.warn,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qText: { color: '#FFFFFF', fontSize: fontSize.base, fontWeight: '800' },
});
