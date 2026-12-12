// Scan UX: the camera on the counter (bill) page, next to the talk button. Scan to bill: it opens
// the scan sheet with target 'bill' ("Add to bill"): only the item whose barcode is in view can be
// added to the bill (server scan-bill.ts, client scanSafeIntents). Stock -> Scan item and More ->
// Scan item still open the stock sheet. Hands-free is paused while the sheet is open (HandsFreeDock).
import { StyleSheet, Text, useWindowDimensions } from 'react-native';

import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, PressableScale, radius, space, ms } from '@/ui';

import { useOwnerUi } from './ownerUi';

export function ScanStockButton() {
  const t = useT();
  // On a phone the word would squeeze the hands-free status next to it: the icon alone (it keeps
  // its spoken label).
  const narrow = useWindowDimensions().width < 480;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={t('dock.scanA11y')}
      onPress={() => useOwnerUi.getState().openScan('bill')}
      style={[styles.button, narrow && styles.iconOnly]}
      testID="dock-scan-item"
    >
      <Icon name="camera" size={narrow ? 24 : 20} color={colors.text} strokeWidth={2.5} />
      {narrow ? null : (
        <Text style={styles.text} numberOfLines={1}>
          {t('dock.scan')}
        </Text>
      )}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: ms(44),
    paddingHorizontal: space.sm + 2,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  iconOnly: { width: ms(48), justifyContent: 'center', paddingHorizontal: 0 },
  text: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', color: colors.text },
});
