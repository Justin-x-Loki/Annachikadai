// Customer Settings: spoken replies (No talkback, Stop speaking button). Reached from the header gear.
// Saved on this device only (src/voice/speechPrefs.ts), same switches as the owner's Settings.
import { ScrollView, StyleSheet } from 'react-native';

import { colors, space } from '@/ui';
import { SpeechSettingsCard } from '@/voice/SpeechSettingsCard';

export default function CustomerSettings() {
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content} testID="customer-settings">
      <SpeechSettingsCard />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: {
    padding: space.md,
    gap: space.md,
    paddingBottom: space.xl,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
});
