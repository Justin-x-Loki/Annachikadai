import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { Gradient } from './Gradient';
import { Icon, type IconName } from './Icon';
import { PressableScale } from './motion';
import { colors, fontSize, gradients, radius, shadow, space, touch } from './theme';

export interface BigButtonProps {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'success' | 'ghost';
  icon?: IconName;
  /** `compact` for in-row buttons (Add, Sign out). */
  size?: 'regular' | 'compact';
  disabled?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

const variants = {
  primary: { fill: gradients.saffron, bg: colors.primary, fg: colors.onPrimary, border: 'transparent', shadow: shadow.glow },
  success: { fill: gradients.leaf, bg: colors.leaf, fg: '#FFFFFF', border: 'transparent', shadow: shadow.md },
  danger: { fill: null, bg: colors.danger, fg: colors.onDanger, border: 'transparent', shadow: shadow.md },
  secondary: { fill: null, bg: colors.surface, fg: colors.text, border: colors.border, shadow: shadow.sm },
  ghost: { fill: null, bg: 'transparent', fg: colors.primaryDark, border: 'transparent', shadow: null },
} as const;

export function BigButton({
  label,
  onPress,
  variant = 'primary',
  icon,
  size = 'regular',
  disabled,
  testID,
  style,
}: BigButtonProps) {
  const v = variants[variant];
  const compact = size === 'compact';
  // Disabled filled buttons turn a flat light sand so they read as clearly off, not muddy.
  const fg = disabled && (v.fill || variant === 'danger') ? colors.textMuted : v.fg;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={[
        styles.base,
        compact && styles.compact,
        { backgroundColor: v.bg, borderColor: v.border },
        !disabled && v.shadow,
        disabled && (v.fill || variant === 'danger' ? styles.disabledFilled : styles.disabled),
        style,
      ]}
    >
      {v.fill && !disabled ? <Gradient colors={v.fill} /> : null}
      <View style={styles.row}>
        {icon ? <Icon name={icon} size={compact ? 20 : 26} color={fg} strokeWidth={2.5} /> : null}
        <Text style={[styles.label, compact && styles.labelCompact, { color: fg }]} numberOfLines={2}>
          {label}
        </Text>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: touch.min,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: radius.md,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  compact: { minHeight: touch.min, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill },
  disabled: { opacity: 0.45 },
  disabledFilled: { backgroundColor: '#EFE5D6', borderColor: '#E2D5C1' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  label: { fontSize: fontSize.large, fontWeight: '800', textAlign: 'center', flexShrink: 1 },
  labelCompact: { fontSize: fontSize.small + 2 },
});
