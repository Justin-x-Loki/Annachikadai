// "Spoken replies" settings card, shared by owner and customer Settings:
// No talkback (the app never speaks) and the floating Stop speaking button. Saved on this device.
import { StyleSheet, Text, View } from 'react-native';

import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, ms, PressableScale, radius, shadow, space } from '@/ui';

import { useNoTalkback, useStopSpeakingPref } from './speechPrefs';

function Switch({
  label,
  on,
  disabled,
  onPress,
  testID,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  onPress(): void;
  testID: string;
}) {
  return (
    <PressableScale
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled: !!disabled }}
      aria-checked={on}
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      style={[styles.switchRow, disabled && styles.off]}
      testID={testID}
    >
      <Text style={[styles.label, styles.flex]}>{label}</Text>
      <View style={[styles.track, on && styles.trackOn]}>
        <View style={[styles.knob, on && styles.knobOn]} />
      </View>
    </PressableScale>
  );
}

export function SpeechSettingsCard() {
  const t = useT();
  const noTalkback = useNoTalkback((s) => s.on);
  const stopButton = useStopSpeakingPref((s) => s.on);

  return (
    <View style={[styles.card, shadow.sm]}>
      <View style={styles.cardHead}>
        <View style={styles.cardIcon}>
          <Icon name="stop" size={20} color={colors.primaryDark} strokeWidth={2.5} />
        </View>
        <Text style={styles.cardTitle}>{t('settings.stopSpeakTitle')}</Text>
      </View>
      <Switch
        label={t('settings.noTalkback')}
        on={noTalkback}
        onPress={() => useNoTalkback.getState().set(!noTalkback)}
        testID="settings-no-talkback"
      />
      <Text style={styles.hint}>{t('settings.noTalkbackHint')}</Text>
      <Switch
        label={t('settings.stopSpeakToggle')}
        on={stopButton}
        disabled={noTalkback}
        onPress={() => useStopSpeakingPref.getState().set(!stopButton)}
        testID="settings-stop-speaking"
      />
      <Text style={[styles.hint, noTalkback && styles.off]}>{t('settings.stopSpeakHint')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  off: { opacity: 0.5 },
  card: {
    gap: space.sm + 4,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  cardIcon: {
    width: ms(36),
    height: ms(36),
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceVariant,
  },
  cardTitle: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '700', color: colors.text },
  hint: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '500', color: colors.textMuted },
  label: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.text },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: ms(48) },
  track: {
    width: ms(52),
    height: ms(30),
    borderRadius: ms(15),
    backgroundColor: '#BDC9CA',
    padding: 3,
    justifyContent: 'center',
  },
  trackOn: { backgroundColor: colors.secondary },
  knob: { width: ms(24), height: ms(24), borderRadius: ms(12), backgroundColor: '#FFFFFF' },
  knobOn: { alignSelf: 'flex-end' },
});
