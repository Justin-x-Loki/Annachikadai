// Web storage: the browser's localStorage, exactly as the stores used it before the native port.
import type { KeyValueStorage } from './storageTypes.ts';

export type { KeyValueStorage };

/** localStorage, or null when it does not exist or access is blocked. */
export function appStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** For zustand's createJSONStorage: throws when unavailable, which turns persistence off. */
export function requireAppStorage(): KeyValueStorage {
  return localStorage;
}

/** supabase-js auth storage. undefined keeps supabase's own default (localStorage on web). */
export const authStorage: KeyValueStorage | undefined = undefined;
