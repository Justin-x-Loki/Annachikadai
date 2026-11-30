import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BigButton, colors, fontSize, space, touch } from '@/ui';
import { DEMO_SHOPS, useSession } from '@/session';

export default function Login() {
  const insets = useSafeAreaInsets();
  const signInAsOwner = useSession((s) => s.signInAsOwner);
  const signInAsCustomer = useSession((s) => s.signInAsCustomer);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
    // On success the route guard moves us away; leave busy on to avoid double taps.
  }

  return (
    <ScrollView
      contentContainerStyle={[styles.root, { paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.xl }]}
    >
      <Text style={styles.title}>Annachikadai</Text>
      <Text style={styles.sub}>Voice-first shop app</Text>

      {!picking ? (
        <View style={styles.stack}>
          <BigButton label="Try as owner" onPress={() => setPicking(true)} disabled={busy} testID="try-owner" style={styles.huge} />
          <BigButton
            label="Try as customer"
            variant="secondary"
            onPress={() => void run(signInAsCustomer)}
            disabled={busy}
            testID="try-customer"
            style={styles.huge}
          />
        </View>
      ) : (
        <View style={styles.stack}>
          <Text style={styles.prompt}>Which shop?</Text>
          {DEMO_SHOPS.map((shop, i) => (
            <BigButton
              key={shop.id}
              label={`${shop.name} · ${shop.area}`}
              onPress={() => void run(() => signInAsOwner(i))}
              disabled={busy}
              testID={`owner-shop-${i + 1}`}
              style={styles.huge}
            />
          ))}
          <BigButton label="Back" variant="secondary" onPress={() => setPicking(false)} disabled={busy} />
        </View>
      )}

      {busy && !error ? <Text style={styles.info}>Signing in…</Text> : null}
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flexGrow: 1, alignItems: 'center', paddingHorizontal: space.lg, backgroundColor: colors.bg, gap: space.md },
  title: { fontSize: 48, fontWeight: '800', color: colors.text },
  sub: { fontSize: fontSize.base, color: colors.textMuted, marginBottom: space.lg },
  stack: { width: '100%', maxWidth: 560, gap: space.md },
  huge: { minHeight: touch.min + 40 },
  prompt: { fontSize: fontSize.large, fontWeight: '700', color: colors.text },
  info: { fontSize: fontSize.base, color: colors.textMuted },
  error: { fontSize: fontSize.base, color: colors.danger, fontWeight: '700', textAlign: 'center' },
});
