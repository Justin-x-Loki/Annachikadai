// "Stop speaking": a floating button shown only while the app is talking (voice replies, the
// briefing, UI lines). One tap cuts off what is being said now; speech stays on, so the next
// reply speaks as usual. The owner or customer can hide the button in Settings (speechPrefs.ts).
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, ms, PressableScale, radius, shadow, space } from '@/ui';
import { useStopSpeakingPref } from './speechPrefs';
import { getVoiceActivity, onVoiceActivity, stopAllSpeech } from './voiceActivity';

function useTtsSpeaking(): boolean {
  const [speaking, setSpeaking] = useState(() => getVoiceActivity().ttsSpeaking);
  useEffect(() => onVoiceActivity((s) => setSpeaking(s.ttsSpeaking)), []);
  return speaking;
}

/** Floats just under the header. `headerHeight` is the header / top bar it sits below. */
export function StopSpeakingButton({ headerHeight }: { headerHeight: number }) {
  const t = useT();
  const enabled = useStopSpeakingPref((s) => s.on);
  const speaking = useTtsSpeaking();
  const insets = useSafeAreaInsets();
  if (!enabled || !speaking) return null;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.host, { top: insets.top + headerHeight + space.sm }]}
    >
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={t('speech.stop')}
        onPress={stopAllSpeech}
        style={[styles.button, shadow.lg]}
        testID="stop-speaking"
      >
        <Icon name="stop" size={20} color={colors.onDanger} strokeWidth={2.75} />
        <Text style={styles.text} numberOfLines={1}>
          {t('speech.stop')}
        </Text>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 50 },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: ms(48),
    paddingHorizontal: space.lg,
    borderRadius: radius.pill,
    backgroundColor: colors.danger,
  },
  text: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: colors.onDanger,
  },
});
