import { StyleSheet, Text, View } from 'react-native';

import { Gradient } from './Gradient';
import { Icon, type IconName } from './Icon';
import { fontSize, gradients } from './theme';

/** Saffron gradient used as the navigator header background. */
export function HeaderBackground() {
  return <Gradient colors={gradients.saffron} direction="horizontal" />;
}

/** Header title: icon bubble + title + small caption line. */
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
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  texts: { flexShrink: 1 },
  title: { fontSize: fontSize.large - 4, fontWeight: '900', color: '#FFFFFF' },
  caption: { fontSize: 14, fontWeight: '700', color: 'rgba(255,255,255,0.85)', letterSpacing: 0.5 },
  captionLarge: { fontSize: fontSize.small, letterSpacing: 0 },
});
