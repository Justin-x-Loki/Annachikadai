import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';

import { Icon } from './Icon';
import { nativeDriver } from './motion';
import { colors, fontSize, radius, shadow, space, fonts, ms } from './theme';

type ToastKind = 'info' | 'error';
export interface ToastOptions {
  /** One button on the toast, e.g. Undo. Pressing it hides the toast. */
  action?: { label: string; onPress(): void };
  durationMs?: number;
  /** 'top' keeps the toast clear of a bottom dock (the owner talk button). */
  placement?: 'top' | 'bottom';
}
type Show = (message: string, kind?: ToastKind, opts?: ToastOptions) => void;

let globalShow: Show | null = null;
let globalHide: (() => void) | null = null;

/** Imperative API: works anywhere once <ToastProvider> is mounted. */
export function showToast(message: string, kind: ToastKind = 'info', opts?: ToastOptions) {
  globalShow?.(message, kind, opts);
}

export function hideToast() {
  globalHide?.();
}

const ToastContext = createContext<Show>(showToast);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{
    message: string;
    kind: ToastKind;
    key: number;
    opts?: ToastOptions;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anim = useState(() => new Animated.Value(0))[0];

  const show = useCallback<Show>(
    (message, kind = 'info', opts) => {
      if (timer.current) clearTimeout(timer.current);
      setToast({ message, kind, key: Date.now(), opts });
      anim.setValue(0);
      Animated.spring(anim, {
        toValue: 1,
        useNativeDriver: nativeDriver,
        speed: 16,
        bounciness: 8,
      }).start();
      timer.current = setTimeout(() => {
        Animated.timing(anim, {
          toValue: 0,
          duration: 220,
          easing: Easing.in(Easing.quad),
          useNativeDriver: nativeDriver,
        }).start(({ finished }) => finished && setToast(null));
      }, opts?.durationMs ?? 3500);
    },
    [anim],
  );
  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setToast(null);
  }, []);

  useEffect(() => {
    globalShow = show;
    globalHide = hide;
    return () => {
      globalShow = null;
      globalHide = null;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [show, hide]);

  const error = toast?.kind === 'error';
  const action = toast?.opts?.action;

  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast ? (
        <View
          pointerEvents={action ? 'box-none' : 'none'}
          style={[styles.host, toast.opts?.placement === 'top' && styles.hostTop]}
        >
          <Animated.View
            key={toast.key}
            accessibilityRole="alert"
            style={[
              styles.toast,
              shadow.lg,
              { backgroundColor: error ? colors.danger : colors.text },
              {
                opacity: anim,
                transform: [
                  { translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [40, 0] }) },
                ],
              },
            ]}
          >
            <View
              style={[styles.iconWrap, { backgroundColor: error ? '#FFFFFF33' : colors.primary }]}
            >
              <Icon name={error ? 'alert' : 'check'} size={20} color="#FFFFFF" strokeWidth={3} />
            </View>
            <Text style={styles.text}>{toast.message}</Text>
            {action ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={action.label}
                testID="toast-action"
                onPress={() => {
                  hide();
                  action.onPress();
                }}
                style={styles.action}
              >
                <Text style={styles.actionText}>{action.label}</Text>
              </Pressable>
            ) : null}
          </Animated.View>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: space.xl + 96,
    alignItems: 'center',
    paddingHorizontal: space.md,
  },
  hostTop: { bottom: undefined, top: 10 },
  action: {
    minHeight: ms(56),
    minWidth: ms(72),
    marginLeft: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontFamily: fonts.body,
    color: colors.text,
    fontSize: fontSize.small,
    fontWeight: '900',
  },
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
  iconWrap: {
    width: ms(34),
    height: ms(34),
    borderRadius: ms(17),
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    fontFamily: fonts.body,
    color: '#FFFFFF',
    fontSize: fontSize.base - 2,
    fontWeight: '700',
    flexShrink: 1,
  },
});
