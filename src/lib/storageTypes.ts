// Key-value storage shape shared by storage.web.ts (localStorage, sync) and storage.native.ts
// (AsyncStorage, async). zustand's persist and supabase-js both accept either form.
export interface KeyValueStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}
