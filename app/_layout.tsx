import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useSession } from '@/session';
import { BigButton, colors, fontSize, space, ToastProvider } from '@/ui';

function FullScreenMessage({ children }: { children: React.ReactNode }) {
  return <View style={styles.center}>{children}</View>;
}

export default function RootLayout() {
  const status = useSession((s) => s.status);
  const role = useSession((s) => s.profile?.role);
  const error = useSession((s) => s.error);
  const init = useSession((s) => s.init);
  const signOut = useSession((s) => s.signOut);

  useEffect(() => {
    init();
  }, [init]);

  let body: React.ReactNode;
  if (status === 'loading') {
    body = (
      <FullScreenMessage>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={styles.msg}>Loading…</Text>
      </FullScreenMessage>
    );
  } else if (status === 'error') {
    body = (
      <FullScreenMessage>
        <Text style={styles.msg}>Something went wrong: {error ?? 'unknown problem'}</Text>
        <BigButton label="Back to start" onPress={() => void signOut()} />
      </FullScreenMessage>
    );
  } else {
    const signedIn = status === 'ready';
    body = (
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="index" />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && role === 'owner'}>
          <Stack.Screen name="owner" />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && role === 'customer'}>
          <Stack.Screen name="customer" />
        </Stack.Protected>
        {/* Dev tools (task 1D): any signed-in user. */}
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="dev/voice" />
        </Stack.Protected>
      </Stack>
    );
  }

  return (
    <SafeAreaProvider>
      <ToastProvider>{body}</ToastProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.lg,
    padding: space.lg,
    backgroundColor: colors.bg,
  },
  msg: { fontSize: fontSize.base, color: colors.text, textAlign: 'center' },
});
