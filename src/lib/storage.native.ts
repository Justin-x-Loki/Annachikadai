// Native storage: AsyncStorage behind the same functions as storage.web.ts. Values and keys are
// the same strings the web build writes to localStorage. Writes never reject (a failed write only
// loses persistence, as a full localStorage does on web).
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { KeyValueStorage } from './storageTypes.ts';

export type { KeyValueStorage };

const asyncStorage: KeyValueStorage = {
  getItem: (key) => AsyncStorage.getItem(key).catch(() => null),
  setItem: (key, value) => AsyncStorage.setItem(key, value).catch(() => {}),
  removeItem: (key) => AsyncStorage.removeItem(key).catch(() => {}),
};

export function appStorage(): KeyValueStorage | null {
  return asyncStorage;
}

export function requireAppStorage(): KeyValueStorage {
  return asyncStorage;
}

/** supabase-js auth storage: the session survives an app restart. */
export const authStorage: KeyValueStorage | undefined = asyncStorage;
