// Native: refresh the session only while the app is in the foreground (supabase-js guidance for
// React Native; without it a token can expire while the app sits in the background).
import type { SupabaseClient } from '@supabase/supabase-js';
import { AppState } from 'react-native';

export function attachAuthRefresh(client: SupabaseClient): void {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') void client.auth.startAutoRefresh();
    else void client.auth.stopAutoRefresh();
  });
}
