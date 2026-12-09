import { StyleSheet, Text, View } from 'react-native';

import type { Unit } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { unitLabel } from '@/lib/lineQty';

import { FadeIn } from './motion';
import { colors, fontSize, radius, shadow, space } from './theme';

export interface LineItemRowProps {
  name: string;
  qty: number;
  unit: Unit;
  ratePaise: number;
  amountPaise: number;
  /** Low-confidence match: shown with a "?" badge, dashed border and "Check" label. */
  uncertain?: boolean;
  /** Owner counter only: small tag such as "0 left" / "4 left" when stock is at or below the reorder level. */
  stockTag?: string | null;
  testID?: string;
}

export function LineItemRow({ name, qty, unit, ratePaise, amountPaise, uncertain = false, stockTag, testID }: LineItemRowProps) {
  const shownUnit = unitLabel(unit, name);
  return (
    <FadeIn from={8}>
      <View
        testID={testID}
        accessibilityLabel={`${name}, ${qty} ${shownUnit}${uncertain ? ', please check' : ''}`}
        style={[styles.row, uncertain ? styles.uncertain : [styles.certain, shadow.sm]]}
      >
        <View style={[styles.qty, uncertain && styles.qtyUncertain]}>
          <Text style={[styles.qtyNum, uncertain && styles.qtyNumUncertain]} numberOfLines={1}>
            {qty}
          </Text>
          <Text style={[styles.qtyUnit, uncertain && styles.qtyNumUncertain]} numberOfLines={1}>
            {shownUnit}
          </Text>
        </View>
        <View style={styles.main}>
          <View style={styles.nameRow}>
            {uncertain ? (
              <View style={styles.q}>
                <Text style={styles.qText}>?</Text>
              </View>
            ) : null}
            <Text style={styles.name}>{name}</Text>
          </View>
          <View style={styles.subRow}>
            <Text style={styles.sub}>
              {formatINR(ratePaise)} / {shownUnit}
              {uncertain ? '  ·  Check' : ''}
            </Text>
            {stockTag ? (
              <View style={styles.stockTag}>
                <Text style={styles.stockTagText}>{stockTag}</Text>
              </View>
            ) : null}
          </View>
        </View>
        <Text style={styles.amount}>{formatINR(amountPaise)}</Text>
      </View>
    </FadeIn>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: space.sm + 4,
    borderRadius: radius.md,
    gap: space.md,
    minHeight: 76,
  },
  certain: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  uncertain: { backgroundColor: colors.warnBg, borderWidth: 3, borderColor: colors.warn, borderStyle: 'dashed' },
  qty: {
    minWidth: 56,
    height: 56,
    paddingHorizontal: 6,
    borderRadius: radius.sm + 2,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyUncertain: { backgroundColor: '#FFE8A3' },
  qtyNum: { fontSize: fontSize.base, fontWeight: '900', color: colors.primaryDark, lineHeight: 24 },
  qtyUnit: { fontSize: fontSize.small, lineHeight: 20, fontWeight: '700', color: colors.primaryDark },
  qtyNumUncertain: { color: colors.warn },
  main: { flex: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  name: { fontSize: fontSize.base, fontWeight: '800', color: colors.text, flexShrink: 1 },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap', marginTop: 2 },
  sub: { fontSize: fontSize.small, color: colors.textMuted },
  stockTag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: colors.dangerSoft },
  stockTagText: { fontSize: fontSize.small, fontWeight: '900', color: colors.danger },
  amount: { fontSize: fontSize.large - 2, fontWeight: '900', color: colors.text },
  q: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.warn,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qText: { color: '#FFFFFF', fontSize: fontSize.base - 2, fontWeight: '900' },
});
