// The one camera sheet for the owner (round 4 integration), opened from Stock, the counter's More
// panel or by voice. While live, the talk control (and hands-free) send the frame taken the moment
// the speech is sent; results land in the confirm card shown over the preview, or as a normal
// stock read-back with Undo on the feedback line.
// Finale: barcodes. While live the sheet reads EAN / UPC codes; the chip says whether the shop sells
// that item or not; the code rides along with the next voice request, and confirming teaches it to
// the catalogue.
// Scan UX: the chip shows every digit ("Barcode 6 291007 901085") and what to do next: "Matched:
// Parle-G 130 g · tap to add stock" (tap: "How many came in?"), or "Not linked to any item in your
// shop yet. Say the item name to link it, or tap to add a new item." (tap: the new-item card with the
// barcode). The result line says which case happened ("Matched: …, +10. Stock 34." / "New item
// added: …"). The purpose line "Receive stock" says the sheet never touches a bill.
// Scan to bill: opened from the counter's camera button the sheet's target is 'bill': "Add to bill ·
// Bill 1", the known chip reads "Matched: <item> · tap to add 1 to bill" (tap: +1 on the active bill,
// with Undo), an unknown code "Not in your shop yet. Add it from Stock first." (no tap), "How many?"
// offers +1 / +2 / +3 / +5 / +10 that add to the bill, and the result line says "Added to Bill 1:
// 10 × <item>. ₹…".
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { Unit } from '@shared/contracts/types.ts';

import { useT } from '@/lib/i18n';
import { ChoiceChips, colors, fonts, fontSize, Icon, PressableScale, radius, space, ms } from '@/ui';

import { CameraSheet, type CameraSheetHandle } from './CameraSheet';
import { useOwnerCatalogue } from './catalogueStore';
import { sendOwnerAudio, setFrameGrabber } from './ownerAudio';
import { useOwnerUi } from './ownerUi';
import { setOwnerBarcodeSource, useOwnerVoice } from './ownerVoice';
import { packText } from './productDraft';
import { cleanName } from './transcript';
import { groupGtin } from './scanText';
import { BILL_QTY_CHOICES, RECEIVE_QTY_CHOICES } from './voiceActions';
import { useBillStore } from './billStore';
import { VoiceConfirm } from './VoiceConfirm';

/** "Parle-G Biscuits 130 g": the name, plus the pack when the name does not already end with it. */
function itemLabel(item: { name: string; pack_size: number | null; unit: Unit; is_loose: boolean }): string {
  const name = cleanName(item.name);
  if (item.is_loose || /\d\s*(g|kg|ml|l|pcs)$/i.test(name)) return name;
  const pack = packText(item.pack_size, item.unit);
  return pack ? `${name} ${pack}` : name;
}

export function OwnerScanSheet() {
  const t = useT();
  const open = useOwnerUi((s) => s.scanOpen);
  const toBill = useOwnerUi((s) => s.scanTarget === 'bill');
  const activeBill = useBillStore((s) => s.active);
  const reading = useOwnerVoice((s) => s.readingImage && s.busy);
  const feedback = useOwnerVoice((s) => s.feedback);
  const scanResult = useOwnerVoice((s) => s.scanResult);
  const undo = useOwnerVoice((s) => s.undo);
  const qtyPrompt = useOwnerVoice((s) => s.qtyPrompt);
  const clarifications = useOwnerVoice((s) => s.clarifications);
  const learn = useOwnerVoice((s) => s.learnBarcode);
  const confirming = useOwnerVoice((s) => s.proposal !== null || s.priceConfirm !== null);
  const items = useOwnerCatalogue((s) => s.items);
  const camera = useRef<CameraSheetHandle>(null);
  const [barcode, setBarcode] = useState<string | null>(null);
  const known = useMemo(() => (barcode ? (items.find((i) => i.gtin === barcode) ?? null) : null), [barcode, items]);

  useEffect(() => {
    if (!open) return;
    setFrameGrabber(() => {
      const c = camera.current;
      if (!c || !c.isLive()) return Promise.reject(new Error('camera not live'));
      return c.getFrame();
    });
    setOwnerBarcodeSource(() => camera.current?.getBarcode() ?? null);
    return () => {
      setFrameGrabber(null);
      setOwnerBarcodeSource(null);
      setBarcode(null);
      // Scan questions ("How many came in?", "scanning stock") mean nothing on the counter, nor does
      // an empty new-item card opened from the barcode chip.
      const v = useOwnerVoice.getState();
      useOwnerVoice.setState({ clarifications: [], scanResult: null, ...(v.proposal?.fromBarcode ? { proposal: null } : {}), ...(v.qtyPrompt?.bill ? { qtyPrompt: null } : {}) });
    };
  }, [open]);

  // Hidden while a confirm card is open: the card shows the barcode itself, and the talk button
  // must stay on a 360x740 screen.
  const chipText = toBill
    ? known
      ? t('scan.barcodeKnownBill', { name: itemLabel(known) })
      : t('scan.barcodeNewBill')
    : known
      ? t('scan.barcodeKnown', { name: itemLabel(known) })
      : t('scan.barcodeNew');
  const chipA11y = toBill
    ? known
      ? t('scan.barcodeTapBill', { name: itemLabel(known) })
      : t('scan.barcodeNewBill')
    : known
      ? t('scan.barcodeTap', { name: itemLabel(known) })
      : t('scan.barcodeNewTap', { code: barcode ?? '' });
  const onChip = (): void => {
    const v = useOwnerVoice.getState();
    if (!barcode) return;
    if (toBill) {
      // An unknown code cannot go on a bill: the chip only says so.
      if (known) void v.addScannedToBill(known.shop_product_id, barcode);
      return;
    }
    if (known) v.askQty(known.shop_product_id);
    else v.proposeBarcodeItem(barcode);
  };
  // Hidden while a confirm card is open: the card shows the barcode itself, and the talk button
  // must stay on a 360x740 screen.
  const chip =
    barcode && !confirming ? (
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={chipA11y}
        disabled={toBill && !known}
        onPress={onChip}
        style={[styles.chip, known ? styles.chipKnown : null]}
        testID="scan-barcode"
      >
        <Text style={styles.chipCode} numberOfLines={2} testID="scan-barcode-code">
          {t('scan.barcodeCode', { code: groupGtin(barcode) })}
        </Text>
        <Text style={styles.chipText} numberOfLines={known ? 2 : 5} testID={known ? 'scan-barcode-known' : 'scan-barcode-new'}>
          {chipText}
        </Text>
      </PressableScale>
    ) : null;

  return (
    <CameraSheet
      ref={camera}
      visible={open}
      onClose={() => useOwnerUi.getState().closeScan()}
      onAudio={sendOwnerAudio}
      hint={reading ? t('scan.reading') : toBill ? t('scan.hintBill') : undefined}
      onBarcode={setBarcode}
      hideTools={confirming}
      purpose={toBill ? (activeBill ? t('scan.purposeBillN', { n: activeBill }) : t('scan.purposeBill')) : t('scan.purpose')}
    >
      {chip}
      {reading ? (
        <View style={styles.reading} testID="scan-reading">
          <Text style={styles.readingText}>{t('scan.reading')}</Text>
        </View>
      ) : qtyPrompt ? (
        <View style={styles.reading} testID="scan-qty">
          <Text style={styles.readingText}>
            {(qtyPrompt.bill ? t('scan.howManyBill', { name: qtyPrompt.label }) : t('voice.howManyCame', { name: qtyPrompt.label })).replace(/\s+/g, ' ').trim()}
          </Text>
          <ChoiceChips
            options={(qtyPrompt.bill ? BILL_QTY_CHOICES : RECEIVE_QTY_CHOICES).map((q) => ({ id: String(q), label: `+${q}` }))}
            onSelect={(id) => void useOwnerVoice.getState().pickQty(Number(id))}
          />
        </View>
      ) : clarifications.length > 0 ? (
        // Scan-fix: questions from scan mode ("which Parle-G?", "barcode and words differ") are
        // answered here; the counter's copy of these chips is hidden behind the sheet.
        <View style={styles.reading} testID="scan-clarify">
          {clarifications.slice(0, 2).map((c, i) => (
            <View key={`${c.question}-${i}`} style={styles.clarify}>
              <Text style={styles.readingText} numberOfLines={3}>
                {c.question}
              </Text>
              {c.options.length > 0 ? (
                <ChoiceChips
                  options={c.options.map((o) => ({ id: o.shop_product_id, label: c.qty ? `${o.label} × ${c.qty}` : o.label }))}
                  onSelect={(id) => void useOwnerVoice.getState().pickChip(i, id)}
                />
              ) : null}
            </View>
          ))}
        </View>
      ) : scanResult || feedback?.text ? (
        <View style={styles.reading} testID="scan-feedback">
          <Text style={styles.readingText} numberOfLines={3}>
            {scanResult ?? feedback?.text}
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
          {learn ? (
            <PressableScale
              accessibilityRole="button"
              onPress={() => void useOwnerVoice.getState().saveBarcode()}
              style={styles.undo}
              testID="scan-save-barcode"
            >
              <Icon name="check" size={18} color={colors.text} strokeWidth={2.5} />
              <Text style={styles.undoText}>{t('scan.saveBarcode', { name: learn.name })}</Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
      <VoiceConfirm maxHeightRatio={0.5} />
    </CameraSheet>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignItems: 'center',
    alignSelf: 'center',
    gap: 2,
    maxWidth: '100%',
    paddingHorizontal: space.md,
    paddingVertical: ms(10),
    minHeight: ms(44),
    borderRadius: radius.lg,
    backgroundColor: 'rgba(8,58,68,0.92)',
  },
  chipKnown: { backgroundColor: colors.ok },
  chipCode: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', color: '#FFFFFF', letterSpacing: 0.5, fontVariant: ['tabular-nums'] },
  chipText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: '#FFFFFF', textAlign: 'center', flexShrink: 1 },
  clarify: { gap: space.xs, alignItems: 'center' },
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
