import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontSize, space, touch } from './theme';

export interface ChoiceOption {
  id: string;
  label: string;
}

export interface ChoiceChipsProps {
  options: ChoiceOption[];
  selectedId?: string | null;
  onSelect: (id: string) => void;
}

export function ChoiceChips({ options, selectedId, onSelect }: ChoiceChipsProps) {
  return (
    <View style={styles.wrap}>
      {options.map((o) => {
        const sel = o.id === selectedId;
        return (
          <Pressable
            key={o.id}
            accessibilityRole="button"
            accessibilityState={{ selected: sel }}
            onPress={() => onSelect(o.id)}
            style={[styles.chip, sel && styles.chipSel]}
          >
            <Text style={[styles.label, sel && styles.labelSel]}>
              {sel ? '✓ ' : ''}
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: touch.min,
    paddingHorizontal: space.md,
    borderRadius: 28,
    borderWidth: 3,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    justifyContent: 'center',
  },
  chipSel: { backgroundColor: colors.primary, borderColor: colors.primary },
  label: { fontSize: fontSize.base, fontWeight: '600', color: colors.text },
  labelSel: { color: colors.onPrimary },
});
