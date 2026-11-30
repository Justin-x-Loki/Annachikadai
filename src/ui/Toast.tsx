import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colors, fontSize, space } from './theme';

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
  const [toast, setToast] = useState<{ message: string; kind: ToastKind } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback<Show>((message, kind = 'info') => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ message, kind });
    timer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  useEffect(() => {
    globalShow = show;
    return () => {
      globalShow = null;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [show]);

  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast ? (
        <View pointerEvents="none" style={styles.host}>
          <View
            accessibilityRole="alert"
            style={[styles.toast, { backgroundColor: toast.kind === 'error' ? colors.danger : colors.text }]}
          >
            <Text style={styles.text}>{toast.message}</Text>
          </View>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, bottom: space.xl, alignItems: 'center', paddingHorizontal: space.md },
  toast: { paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: 12, maxWidth: 640 },
  text: { color: '#FFFFFF', fontSize: fontSize.base, fontWeight: '600', textAlign: 'center' },
});
