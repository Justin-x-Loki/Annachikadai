// App entry. iOS/Android have no localStorage; expo-sqlite installs a synchronous, SQLite-backed one
// (a no-op on web) before any store reads it: cart, open bills, language, speech prefs, the
// Supabase session. Then hand over to Expo Router as usual.
import 'expo-sqlite/localStorage/install';
import 'expo-router/entry';
