// The one camera sheet for the owner (round 4 integration), opened from Stock, the counter's More
// panel or by voice. While live, the talk control (and hands-free) send the frame taken the moment
// the speech is sent; results land in the confirm card shown over the preview, or as a normal
// stock read-back with Undo on the feedback line.
import { useEffect, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, PressableScale, radius, space } from '@/ui';

import { CameraSheet, type CameraSheetHandle } from './CameraSheet';
import { sendOwnerAudio, setFrameGrabber } from './ownerAudio';
import { useOwnerUi } from './ownerUi';
import { useOwnerVoice } from './ownerVoice';
import { VoiceConfirm } from './VoiceConfirm';

export function OwnerScanSheet() {
  const t = useT();
  const open = useOwnerUi((s) => s.scanOpen);
  const reading = useOwnerVoice((s) => s.readingImage && s.busy);
  const feedback = useOwnerVoice((s) => s.feedback);
  const undo = useOwnerVoice((s) => s.undo);
  const camera = useRef<CameraSheetHandle>(null);

  useEffect(() => {
    if (!open) return;
    setFrameGrabber(() => {
      const c = camera.current;
      if (!c || !c.isLive()) return Promise.reject(new Error('camera not live'));
      return c.getFrame();
    });
    return () => setFrameGrabber(null);
  }, [open]);

  return (
    <CameraSheet
      ref={camera}
      visible={open}
      onClose={() => useOwnerUi.getState().closeScan()}
      onAudio={sendOwnerAudio}
      hint={reading ? t('scan.reading') : undefined}
    >
      {reading ? (
        <View style={styles.reading} testID="scan-reading">
          <Text style={styles.readingText}>{t('scan.reading')}</Text>
        </View>
      ) : feedback?.text ? (
        <View style={styles.reading} testID="scan-feedback">
          <Text style={styles.readingText} numberOfLines={3}>
            {feedback.text}
          </Text>
          {undo ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={undo.label}
              onPress={() => void useOwnerVoice.getState().runUndo()}
              style={styles.undo}
              testID="scan-undo"
            >
              <Icon name="undo" size={18} color={colors.text} strokeWidth={2.5} />
              <Text style={styles.undoText}>{undo.label}</Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
      <VoiceConfirm maxHeightRatio={0.5} />
    </CameraSheet>
  );
}

const styles = StyleSheet.create({
  reading: {
    gap: space.xs,
    alignItems: 'center',
    padding: space.sm,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.92)',
  },
  undo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  undoText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.text,
  },
  readingText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
  },
});
