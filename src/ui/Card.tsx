import type { ReactNode } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type IconName } from './Icon';
import { PressableScale } from './motion';
import { colors, fontSize, radius, shadow, space, fonts, ms } from './theme';

export function Card({
  children,
  style,
  testID,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  return (
    <View testID={testID} style={[styles.card, shadow.md, style]}>
      {children}
    </View>
  );
}

/** Section heading with an optional icon bubble and right-aligned slot (count, action). */
export function SectionTitle({
  title,
  icon,
  right,
}: {
  title: string;
  icon?: IconName;
  right?: ReactNode;
}) {
  return (
    <View style={styles.section}>
      {icon ? (
        <View style={styles.sectionIcon}>
          <Icon name={icon} size={20} color={colors.primaryDark} strokeWidth={2.5} />
        </View>
      ) : null}
      <Text style={styles.sectionText}>{title}</Text>
      {right ? <View style={styles.sectionRight}>{right}</View> : null}
    </View>
  );
}

/** Friendly empty state: big soft icon + one line of guidance. */
export function EmptyState({
  icon,
  title,
  hint,
}: {
  icon: IconName;
  title: string;
  hint?: string;
}) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}>
        <Icon name={icon} size={40} color={colors.primary} strokeWidth={2} />
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      {hint ? <Text style={styles.emptyHint}>{hint}</Text> : null}
    </View>
  );
}

/** Round icon-only button with an accessible label. */
export function IconButton({
  icon,
  label,
  onPress,
  tone = 'light',
  large = false,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  /** `light` = white glass on a coloured header; `plain` = on cream background. */
  tone?: 'light' | 'plain';
  /** 56 px target (owner screens) instead of 48 px. */
  large?: boolean;
  testID?: string;
}) {
  const light = tone === 'light';
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      testID={testID}
      to={0.9}
      style={[
        styles.iconBtn,
        large && styles.iconBtnLarge,
        light ? styles.iconBtnLight : styles.iconBtnPlain,
      ]}
    >
      <Icon name={icon} size={22} color={light ? '#FFFFFF' : colors.text} strokeWidth={2.5} />
    </PressableScale>
  );
}

/** Small rounded label (status, counts). */
export function Pill({
  label,
  color,
  bg,
  icon,
}: {
  label: string;
  color: string;
  bg: string;
  icon?: IconName;
}) {
  return (
    <View style={[styles.pill, { backgroundColor: bg }]}>
      {icon ? <Icon name={icon} size={16} color={color} strokeWidth={3} /> : null}
      <Text style={[styles.pillText, { color }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.md,
    gap: space.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  section: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs },
  sectionIcon: {
    width: ms(36),
    height: ms(36),
    borderRadius: ms(18),
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionText: {
    fontFamily: fonts.body,
    fontSize: fontSize.large - 4,
    fontWeight: '900',
    color: colors.text,
    flex: 1,
  },
  sectionRight: { alignItems: 'flex-end' },
  empty: {
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.lg,
    paddingHorizontal: space.md,
  },
  emptyIcon: {
    width: ms(84),
    height: ms(84),
    borderRadius: ms(42),
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.xs,
  },
  emptyTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
  },
  emptyHint: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: colors.textMuted,
    textAlign: 'center',
  },
  iconBtnLarge: { width: ms(56), height: ms(56), borderRadius: ms(28) },
  iconBtn: {
    width: ms(48),
    height: ms(48),
    borderRadius: ms(24),
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnLight: {
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  iconBtnPlain: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.sm + 4,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  pillText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
});
