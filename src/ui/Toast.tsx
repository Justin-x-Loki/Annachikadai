import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';

import { Icon } from './Icon';
import { nativeDriver } from './motion';
import { colors, fontSize, radius, shadow, space } from './theme';

type ToastKind = 'info' | 'error';
type Show = (message: string, kind?: ToastKind) => void;

let globalShow: Show | null = null;

/** Imperative API: works anywhere once <ToastProvider> is mounted. */
export function showToast(message: string, kind: ToastKind = 'info') {
  globalShow?.(message, kind);
}

const ToastContext = createContext<Show>(showToast);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; kind: ToastKind; key: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anim = useState(() => new Animated.Value(0))[0];

  const show = useCallback<Show>(
    (message, kind = 'info') => {
      if (timer.current) clearTimeout(timer.current);
      setToast({ message, kind, key: Date.now() });
      anim.setValue(0);
      Animated.spring(anim, { toValue: 1, useNativeDriver: nativeDriver, speed: 16, bounciness: 8 }).start();
      timer.current = setTimeout(() => {
        Animated.timing(anim, { toValue: 0, duration: 220, easing: Easing.in(Easing.quad), useNativeDriver: nativeDriver }).start(
          ({ finished }) => finished && setToast(null),
        );
      }, 3500);
    },
    [anim],
  );

  useEffect(() => {
    globalShow = show;
    return () => {
      globalShow = null;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [show]);

  const error = toast?.kind === 'error';

  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast ? (
        <View pointerEvents="none" style={styles.host}>
          <Animated.View
            key={toast.key}
            accessibilityRole="alert"
            style={[
              styles.toast,
              shadow.lg,
              { backgroundColor: error ? colors.danger : colors.text },
              {
                opacity: anim,
                transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [40, 0] }) }],
              },
            ]}
          >
            <View style={[styles.iconWrap, { backgroundColor: error ? '#FFFFFF33' : colors.leaf }]}>
              <Icon name={error ? 'alert' : 'check'} size={20} color="#FFFFFF" strokeWidth={3} />
            </View>
            <Text style={styles.text}>{toast.message}</Text>
          </Animated.View>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, bottom: space.xl + 96, alignItems: 'center', paddingHorizontal: space.md },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 4,
    paddingLeft: space.sm + 4,
    paddingRight: space.lg,
    paddingVertical: space.sm + 4,
    borderRadius: radius.pill,
    maxWidth: 640,
  },
  iconWrap: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  text: { color: '#FFFFFF', fontSize: fontSize.base - 2, fontWeight: '700', flexShrink: 1 },
});
