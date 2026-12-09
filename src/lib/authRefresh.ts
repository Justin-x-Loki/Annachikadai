// Web (and tsc / Vitest): supabase-js already pauses token refresh with tab visibility.
// Metro loads authRefresh.native.ts on Android / iOS.
import type { SupabaseClient } from '@supabase/supabase-js';

export function attachAuthRefresh(_client: SupabaseClient): void {}
