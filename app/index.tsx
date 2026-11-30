import { StyleSheet, Text, View } from 'react-native';

import { formatINR } from '@shared/money.ts';

// Placeholder. Wave 1E replaces it with the login screen (Try as owner / Try as customer).
// The formatINR import proves `_shared` code resolves in Metro (Wave 0 spike c).
export default function Index() {
  return (
    <View style={styles.root}>
      <Text style={styles.title}>Annachikadai</Text>
      <Text style={styles.sub}>Voice-first shop app · MVP scaffold</Text>
      <Text style={styles.sub} testID="shared-check">
        Shared code OK: {formatINR(1234567)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  title: { fontSize: 48, fontWeight: '700' },
  sub: { fontSize: 22, marginTop: 8, color: '#444' },
});
