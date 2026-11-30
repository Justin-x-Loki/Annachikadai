import { Pressable, StyleSheet, Text } from 'react-native';

import type { BillNo } from '@shared/contracts/types.ts';

import { billColors, fontSize, touch } from './theme';

export interface BillBadgeProps {
  billNo: BillNo;
  active?: boolean;
  onPress?: () => void;
  testID?: string;
}

/** Colour + big number. Active state adds a thick ring and a check mark, so it is not colour-only. */
export function BillBadge({ billNo, active = false, onPress, testID }: BillBadgeProps) {
  const c = billColors[billNo];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Bill ${billNo}, ${c.name}${active ? ', selected' : ''}`}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      disabled={!onPress}
      testID={testID}
      style={[styles.base, { backgroundColor: c.bg }, active ? styles.active : styles.inactive]}
    >
      <Text style={[styles.num, { color: c.fg }]}>{billNo}</Text>
      {active ? <Text style={[styles.tick, { color: c.fg }]}>✓</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minWidth: touch.min + 16,
    minHeight: touch.min + 16,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 4,
    paddingHorizontal: 12,
  },
  active: { borderWidth: 6, borderColor: '#111111' },
  inactive: { borderWidth: 3, borderColor: 'transparent', opacity: 0.85 },
  num: { fontSize: fontSize.title, fontWeight: '800' },
  tick: { fontSize: fontSize.large, fontWeight: '800' },
});
