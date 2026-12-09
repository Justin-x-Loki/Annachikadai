// Native-only globals the shared code expects. Imported first by src/lib/supabase.ts.
//  - URL: React Native's URL has no `protocol` / `pathname` setters; @supabase/realtime-js assigns
//    them while building the client (lib/transformers.ts httpEndpointURL), which throws in strict mode.
//  - crypto.randomUUID / getRandomValues: Hermes has no Web Crypto; billStore.newUuid() and
//    supabase-js use them.
import 'react-native-url-polyfill/auto';
import { getRandomValues, randomUUID } from 'expo-crypto';

type CryptoLike = { randomUUID?: () => string; getRandomValues?: typeof getRandomValues };
const g = globalThis as { crypto?: CryptoLike };
g.crypto ??= {};
if (typeof g.crypto.randomUUID !== 'function') g.crypto.randomUUID = randomUUID;
if (typeof g.crypto.getRandomValues !== 'function') g.crypto.getRandomValues = getRandomValues;
