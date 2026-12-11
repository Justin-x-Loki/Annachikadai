// Native build: no live preview yet (the app ships as a web app). Same props and handle as
// CameraSheet.web.tsx, so callers do not branch; Metro picks the .web file on web.
import { useImperativeHandle } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';

import { useT } from '@/lib/i18n';
import { BigButton, colors, fonts, fontSize, space } from '@/ui';

import type { CameraSheetProps } from './cameraTypes';

export type { CameraSheetHandle, CameraSheetProps } from './cameraTypes';

export function CameraSheet({ visible, onClose, purpose, ref }: CameraSheetProps) {
  const t = useT();
  useImperativeHandle(ref, () => ({
    getFrame: () => Promise.reject(new Error(t('scan.unsupported'))),
    isLive: () => false,
    getBarcode: () => null,
  }));
  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose}>
      <View style={styles.root} testID="camera-sheet">
        {purpose ? <Text style={styles.text}>{purpose}</Text> : null}
        <Text style={styles.text}>{t('scan.unsupported')}</Text>
        <BigButton label={t('scan.close')} icon="x" onPress={onClose} variant="secondary" />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.lg, padding: space.lg, backgroundColor: colors.secondary },
  text: { fontFamily: fonts.body, fontSize: fontSize.base, color: '#FFFFFF', textAlign: 'center' },
});
