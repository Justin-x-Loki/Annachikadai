import { createClient } from '@supabase/supabase-js';

import type { Database } from './database.types.ts';

// Public by design (protected by RLS). Never put the service-role key in the app.
const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (!url || !publishableKey) {
  throw new Error('Missing EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY (see .env.example)');
}

/** Region of the Supabase project; Edge Functions are invoked here so they run next to the DB. */
export const SUPABASE_REGION = process.env.EXPO_PUBLIC_SUPABASE_REGION || undefined;

export const supabase = createClient<Database>(url, publishableKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    // SPA on web uses localStorage (default). Native needs AsyncStorage: post-MVP (§8).
    detectSessionInUrl: false,
  },
});
