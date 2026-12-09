// Native: call `cb` whenever the app comes back to the foreground (the native counterpart of the
// web build's window focus / visibilitychange reload in realtime.ts).
import { AppState } from 'react-native';

export function onAppForeground(cb: () => void): () => void {
  let last = AppState.currentState;
  const sub = AppState.addEventListener('change', (next) => {
    if (next === 'active' && last !== 'active') cb();
    last = next;
  });
  return () => sub.remove();
}
