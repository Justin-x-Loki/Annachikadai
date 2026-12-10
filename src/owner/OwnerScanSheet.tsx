// The one camera sheet for the owner (round 4 integration), opened from Stock, the counter's More
// panel or by voice. While live, the talk control (and hands-free) send the frame taken the moment
// the speech is sent; results land in the confirm card shown over the preview, or as a normal
// stock read-back with Undo on the feedback line.
// Finale: barcodes. While live the sheet reads EAN / UPC codes; the chip says whether the shop sells
// that item ("Barcode 8901063… ✓ Parle-G 130 g", tap for "How many came in?") or not ("new item");
// the code rides along with the next voice request, and confirming teaches it to the catalogue.
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { shortGtin } from '@shared/barcode.ts';
import type { Unit } from '@shared/contracts/types.ts';

import { useT } from '@/lib/i18n';
import { ChoiceChips, colors, fonts, fontSize, Icon, PressableScale, radius, space } from '@/ui';

import { CameraSheet, type CameraSheetHandle } from './CameraSheet';
import { useOwnerCatalogue } from './catalogueStore';
import { sendOwnerAudio, setFrameGrabber } from './ownerAudio';
import { useOwnerUi } from './ownerUi';
import { setOwnerBarcodeSource, useOwnerVoice } from './ownerVoice';
import { packText } from './productDraft';
import { cleanName } from './transcript';
import { RECEIVE_QTY_CHOICES } from './voiceActions';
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
  const reading = useOwnerVoice((s) => s.readingImage && s.busy);
  const feedback = useOwnerVoice((s) => s.feedback);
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
      // Scan questions ("How many came in?", "scanning stock") mean nothing on the counter.
      useOwnerVoice.setState({ clarifications: [] });
    };
  }, [open]);

  const chip = barcode ? (
    known ? (
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={t('scan.barcodeTap', { name: itemLabel(known) })}
        onPress={() => useOwnerVoice.getState().askQty(known.shop_product_id)}
        style={[styles.chip, styles.chipKnown]}
        testID="scan-barcode"
      >
        <Text style={styles.chipText} numberOfLines={2}>
          {t('scan.barcodeKnown', { code: shortGtin(barcode), name: itemLabel(known) })}
        </Text>
      </PressableScale>
    ) : (
      <View style={styles.chip} testID="scan-barcode">
        <Text style={styles.chipText} numberOfLines={2}>
          {t('scan.barcodeNew', { code: shortGtin(barcode) })}
        </Text>
      </View>
    )
  ) : null;

  return (
    <CameraSheet
      ref={camera}
      visible={open}
      onClose={() => useOwnerUi.getState().closeScan()}
      onAudio={sendOwnerAudio}
      hint={reading ? t('scan.reading') : undefined}
      onBarcode={setBarcode}
      hideTools={confirming}
    >
      {chip}
      {reading ? (
        <View style={styles.reading} testID="scan-reading">
          <Text style={styles.readingText}>{t('scan.reading')}</Text>
        </View>
      ) : qtyPrompt ? (
        <View style={styles.reading} testID="scan-qty">
          <Text style={styles.readingText}>{t('voice.howManyCame', { name: qtyPrompt.label }).replace(/\s+/g, ' ').trim()}</Text>
          <ChoiceChips
            options={RECEIVE_QTY_CHOICES.map((q) => ({ id: String(q), label: `+${q}` }))}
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
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 6,
    maxWidth: '100%',
    paddingHorizontal: space.md,
    paddingVertical: 10,
    minHeight: 44,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(8,58,68,0.92)',
  },
  chipKnown: { backgroundColor: colors.ok },
  chipText: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '800', color: '#FFFFFF', flexShrink: 1 },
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
