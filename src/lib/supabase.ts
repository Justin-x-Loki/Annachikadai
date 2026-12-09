// Must stay the first import: native URL / crypto polyfills (a no-op file on web).
import './polyfills';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { attachAuthRefresh } from './authRefresh';
import type { Database } from './database.types.ts';
import { authStorage } from './storage';

// Public by design (protected by RLS). Never put the service-role key in the app.
const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

/** False when the build had no Supabase URL / publishable key (e.g. `docker compose up` without a .env). */
export const isSupabaseConfigured = Boolean(url && publishableKey);

export const SUPABASE_NOT_CONFIGURED_MESSAGE =
  'Backend key not set: copy .env.example to .env and add the Supabase URL and publishable key, then rebuild.';

/** Region of the Supabase project; Edge Functions are invoked here so they run next to the DB. */
export const SUPABASE_REGION = process.env.EXPO_PUBLIC_SUPABASE_REGION || undefined;

/**
 * The real client when configured. Otherwise a stand-in that throws a clear error on first use,
 * so importing this module never crashes the app; callers check `isSupabaseConfigured` first.
 */
export const supabase: SupabaseClient<Database> = isSupabaseConfigured
  ? createClient<Database>(url as string, publishableKey as string, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // Web: supabase's default (localStorage, same key as before). Native: AsyncStorage.
        ...(authStorage ? { storage: authStorage } : {}),
        detectSessionInUrl: false,
      },
    })
  : (new Proxy(
      {},
      {
        get(_target, prop) {
          // Let promise checks and dev tooling inspect the stand-in without throwing.
          if (typeof prop === 'symbol' || prop === 'then') return undefined;
          throw new Error(SUPABASE_NOT_CONFIGURED_MESSAGE);
        },
      },
    ) as SupabaseClient<Database>);

if (isSupabaseConfigured) attachAuthRefresh(supabase);
