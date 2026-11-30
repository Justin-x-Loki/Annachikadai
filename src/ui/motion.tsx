// Lightweight motion primitives on React Native's built-in Animated API (no extra native deps).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Platform,
  Pressable,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export const nativeDriver = Platform.OS !== 'web';

/** Tracks the OS "reduce motion" setting; animations collapse to instant when it is on. */
let reduceMotion = false;
void AccessibilityInfo.isReduceMotionEnabled?.()
  .then((v) => {
    reduceMotion = v;
  })
  .catch(() => {});
AccessibilityInfo.addEventListener?.('reduceMotionChanged', (v) => {
  reduceMotion = v;
});
export const prefersReducedMotion = () => reduceMotion;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export interface PressableScaleProps extends Omit<PressableProps, 'style' | 'children'> {
  style?: StyleProp<ViewStyle>;
  /** Scale while pressed. Default 0.96. */
  to?: number;
  children?: ReactNode;
}

/** Pressable that springs down slightly while held. Layout styles apply to the pressable itself. */
export function PressableScale({ to = 0.96, style, onPressIn, onPressOut, children, ...rest }: PressableScaleProps) {
  const scale = useState(() => new Animated.Value(1))[0];
  const animate = (v: number) => {
    if (prefersReducedMotion()) return;
    Animated.spring(scale, { toValue: v, useNativeDriver: nativeDriver, speed: 40, bounciness: v === 1 ? 8 : 0 }).start();
  };

  return (
    <AnimatedPressable
      {...rest}
      onPressIn={(e) => {
        if (!rest.disabled) animate(to);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        animate(1);
        onPressOut?.(e);
      }}
      style={[style, { transform: [{ scale }] }]}
    >
      {children}
    </AnimatedPressable>
  );
}

export interface FadeInProps {
  children: ReactNode;
  delay?: number;
  /** Start offset in px (slides up into place). Default 12. */
  from?: number;
  style?: StyleProp<ViewStyle>;
}

/** Fades + slides its children in once, on mount. */
export function FadeIn({ children, delay = 0, from = 12, style }: FadeInProps) {
  const t = useState(() => new Animated.Value(prefersReducedMotion() ? 1 : 0))[0];
  useEffect(() => {
    if (prefersReducedMotion()) return;
    Animated.timing(t, {
      toValue: 1,
      duration: 320,
      delay,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: nativeDriver,
    }).start();
  }, [t, delay]);
  return (
    <Animated.View
      style={[
        style,
        { opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [from, 0] }) }] },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/** A 0→1 loop value (for pulses / breathing). Stops when `active` is false. */
export function useLoop(active: boolean, duration = 1200): Animated.Value {
  const v = useState(() => new Animated.Value(0))[0];
  useEffect(() => {
    if (!active || prefersReducedMotion()) {
      v.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(v, { toValue: 1, duration, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }),
    );
    loop.start();
    return () => loop.stop();
  }, [active, duration, v]);
  return v;
}

/** Springs from 0.6 to 1 whenever `trigger` changes (pop-in for totals, check marks, etc.). */
export function usePop(trigger: unknown): Animated.Value {
  const v = useState(() => new Animated.Value(1))[0];
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (prefersReducedMotion()) return;
    v.setValue(0.85);
    Animated.spring(v, { toValue: 1, useNativeDriver: nativeDriver, speed: 18, bounciness: 14 }).start();
  }, [trigger, v]);
  return v;
}
