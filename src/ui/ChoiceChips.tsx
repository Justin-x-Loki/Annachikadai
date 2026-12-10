import { StyleSheet, Text, View } from 'react-native';

import { Icon } from './Icon';
import { PressableScale } from './motion';
import { colors, fontSize, radius, shadow, space, touch, fonts } from './theme';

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
          <PressableScale
            key={o.id}
            accessibilityRole="button"
            accessibilityState={{ selected: sel }}
            onPress={() => onSelect(o.id)}
            style={[styles.chip, sel ? [styles.chipSel, shadow.glow] : shadow.sm]}
          >
            {sel ? <Icon name="check" size={20} color={colors.onPrimary} strokeWidth={3} /> : null}
            <Text style={[styles.label, sel && styles.labelSel]}>{o.label}</Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: touch.min,
    paddingHorizontal: space.md + 2,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chipSel: { backgroundColor: colors.primary, borderColor: colors.primary },
  label: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '700',
    color: colors.primaryDark,
  },
  labelSel: { color: colors.onPrimary },
});
