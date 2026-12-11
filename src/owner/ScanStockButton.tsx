// Scan UX: the camera on the counter (bill) page, next to the talk button. It opens the same
// stock-only scan sheet as Stock -> Scan item and More -> Scan item: nothing scanned there ever goes
// on a bill (scan mode on the server, scanSafeIntents on the client), and hands-free is paused while
// the sheet is open (HandsFreeDock).
import { StyleSheet, Text } from 'react-native';

import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, PressableScale, radius, space } from '@/ui';

import { useOwnerUi } from './ownerUi';

export function ScanStockButton() {
  const t = useT();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={t('dock.scanA11y')}
      onPress={() => useOwnerUi.getState().openScan()}
      style={styles.button}
      testID="dock-scan-item"
    >
      <Icon name="camera" size={20} color={colors.text} strokeWidth={2.5} />
      <Text style={styles.text} numberOfLines={1}>
        {t('dock.scan')}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: space.sm + 2,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  text: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', color: colors.text },
});
