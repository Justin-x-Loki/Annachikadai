import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useSession } from '@/session';
import { BigButton, colors, EmptyState, space, ToastProvider } from '@/ui';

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
        <EmptyState icon="store" title="Opening the shop…" />
        <ActivityIndicator size="large" color={colors.primary} />
      </FullScreenMessage>
    );
  } else if (status === 'error') {
    body = (
      <FullScreenMessage>
        <EmptyState icon="alert" title="Something went wrong" hint={error ?? 'unknown problem'} />
        <BigButton label="Back to start" icon="arrowLeft" onPress={() => void signOut()} />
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
        <Stack.Protected guard={signedIn && role === 'distributor'}>
          <Stack.Screen name="distributor" />
        </Stack.Protected>
        {/* Dev tools: development builds only. In a production export the guard is false,
            so /dev/* redirects away like any other protected route. Owners and customers only:
            open to every signed-in role, a distributor landed on /dev/voice instead of
            /distributor (the router picks the first screen the user may see). */}
        <Stack.Protected guard={__DEV__ && signedIn && (role === 'owner' || role === 'customer')}>
          <Stack.Screen name="dev/voice" />
          <Stack.Screen name="dev/close-sheet" />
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
});
