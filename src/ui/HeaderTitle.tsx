import { StyleSheet, Text, View } from 'react-native';

import { Icon, type IconName } from './Icon';
import { colors, fonts, fontSize, radius } from './theme';

/** Flat brand-teal navigator header background. */
export function HeaderBackground() {
  return <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.primary }]} />;
}

/** Header title: rounded icon tile + title + small caption line. */
export function HeaderTitle({
  title,
  caption,
  icon = 'store',
  captionLarge = false,
}: {
  title: string;
  caption?: string;
  icon?: IconName;
  /** Caption at body size (owner screens: no text under 18 px). */
  captionLarge?: boolean;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.bubble}>
        <Icon name={icon} size={22} color="#FFFFFF" strokeWidth={2.5} />
      </View>
      <View style={styles.texts}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {caption ? (
          <Text style={[styles.caption, captionLarge && styles.captionLarge]} numberOfLines={1}>
            {caption}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, maxWidth: 520 },
  bubble: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  texts: { flexShrink: 1 },
  title: {
    fontFamily: fonts.body,
    fontSize: fontSize.large - 4,
    fontWeight: '900',
    color: '#FFFFFF',
  },
  caption: {
    fontFamily: fonts.body,
    fontSize: 14,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.85)',
    letterSpacing: 0.5,
  },
  captionLarge: { fontFamily: fonts.body, fontSize: fontSize.small, letterSpacing: 0 },
});
