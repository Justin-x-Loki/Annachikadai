import { useEffect, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

import type { BillNo } from '@shared/contracts/types.ts';

import { Icon } from './Icon';
import { nativeDriver, PressableScale, prefersReducedMotion } from './motion';
import { billColors, colors, radius, shadow, fonts, ms } from './theme';

export interface BillBadgeProps {
  billNo: BillNo;
  active?: boolean;
  /** Bill has items / is open (shows a dot when not active). */
  open?: boolean;
  onPress?: () => void;
  testID?: string;
}

/** Colour + big number. Active state adds a thick ring, lift and a check mark, so it is not colour-only. */
export function BillBadge({
  billNo,
  active = false,
  open = false,
  onPress,
  testID,
}: BillBadgeProps) {
  const c = billColors[billNo];
  const lift = useState(() => new Animated.Value(active ? 1 : 0))[0];

  useEffect(() => {
    if (prefersReducedMotion()) {
      lift.setValue(active ? 1 : 0);
      return;
    }
    Animated.spring(lift, {
      toValue: active ? 1 : 0,
      useNativeDriver: nativeDriver,
      speed: 20,
      bounciness: 10,
    }).start();
  }, [active, lift]);

  const scale = lift.interpolate({ inputRange: [0, 1], outputRange: [1, 1.08] });

  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={`Bill ${billNo}, ${c.name}${active ? ', selected' : ''}`}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      disabled={!onPress}
      testID={testID}
      to={0.92}
    >
      <Animated.View
        style={[
          styles.base,
          { backgroundColor: c.bg, transform: [{ scale }] },
          active ? [styles.active, shadow.md] : styles.inactive,
        ]}
      >
        <Text style={[styles.num, { color: c.fg }]}>{billNo}</Text>
        {active ? (
          <View style={styles.tick}>
            <Icon name="check" size={16} color={colors.text} strokeWidth={3.5} />
          </View>
        ) : open ? (
          <View style={[styles.dot, { backgroundColor: c.fg }]} />
        ) : null}
      </Animated.View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    width: ms(58),
    height: ms(58),
    borderRadius: radius.md + 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  active: { borderWidth: 4, borderColor: colors.text },
  inactive: { borderWidth: 4, borderColor: 'transparent' },
  num: { fontFamily: fonts.body, fontSize: ms(30), fontWeight: '900' },
  tick: {
    position: 'absolute',
    top: -8,
    right: -8,
    width: ms(26),
    height: ms(26),
    borderRadius: ms(13),
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: colors.text,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: { position: 'absolute', bottom: 7, width: 8, height: 8, borderRadius: 4 },
});
