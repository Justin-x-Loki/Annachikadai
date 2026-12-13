// Scan UX: the camera on the counter (bill) page, next to the talk button. Scan to bill: it opens
// the scan sheet with target 'bill' ("Add to bill"): only the item whose barcode is in view can be
// added to the bill (server scan-bill.ts, client scanSafeIntents). Reliability fix 6: More -> Scan item
// on the bill page opens the bill sheet too; only Stock -> Scan item opens the stock sheet. On a phone
// the button is a labelled "Scan" beside the talk button. Hands-free is paused while the sheet is open.
import { StyleSheet, Text, useWindowDimensions } from 'react-native';

import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, PressableScale, radius, space, ms } from '@/ui';

import { useOwnerUi } from './ownerUi';

export interface ScanStockButtonProps {
  /** Reliability fix 6, phone dock: a tall labelled button beside the talk button (camera icon over
   *  "Scan"), as high as the talk button (`compact`: the 96 px talk button). */
  beside?: boolean;
  compact?: boolean;
}

export function ScanStockButton({ beside = false, compact = false }: ScanStockButtonProps) {
  const t = useT();
  // The old phone layout (end of the hands-free row) is gone: on a phone the button sits beside
  // the talk button with its label. Elsewhere (desktop dock) it is a row button.
  const narrow = useWindowDimensions().width < 480;
  if (beside) {
    return (
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={t('dock.scanA11y')}
        onPress={() => useOwnerUi.getState().openScan('bill')}
        style={[styles.beside, { minHeight: ms(compact ? 96 : 140) }]}
        testID="dock-scan-item"
      >
        <Icon name="camera" size={ms(compact ? 26 : 30)} color={colors.primaryDark} strokeWidth={2.5} />
        <Text style={styles.besideText} numberOfLines={1} adjustsFontSizeToFit>
          {t('dock.scan')}
        </Text>
      </PressableScale>
    );
  }
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={t('dock.scanA11y')}
      onPress={() => useOwnerUi.getState().openScan('bill')}
      style={[styles.button, narrow && styles.narrow]}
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
    minHeight: ms(44),
    paddingHorizontal: space.sm + 2,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  narrow: { paddingHorizontal: space.sm },
  beside: {
    width: ms(76),
    alignSelf: 'flex-start',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radius.lg + 4,
    borderWidth: 2,
    borderColor: colors.primaryDark,
    backgroundColor: colors.surface,
    paddingHorizontal: 4,
  },
  besideText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.primaryDark,
  },
  text: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', color: colors.text },
});
