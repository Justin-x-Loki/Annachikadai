// What a voice command left waiting for the owner (round 4 integration): the new-item confirm card
// (add_product, always confirmed) or a rate picked by price (set_price needs_confirm). Shown over
// every owner tab, and inside the camera sheet while it is open. "seri" / "haan" / "ok" by voice
// does the same as the Confirm / Yes button (src/owner/ownerVoice.ts).
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { formatINR } from '@shared/money.ts';

import { useT } from '@/lib/i18n';
import { BigButton, colors, fonts, fontSize, radius, shadow, space } from '@/ui';

import { useOwnerVoice } from './ownerVoice';
import { ProductConfirmCard } from './ProductConfirmCard';

export function VoiceConfirm({ maxHeightRatio = 0.62 }: { maxHeightRatio?: number }) {
  const t = useT();
  const { height } = useWindowDimensions();
  const proposal = useOwnerVoice((s) => s.proposal);
  const priceConfirm = useOwnerVoice((s) => s.priceConfirm);
  const busy = useOwnerVoice((s) => s.busy);
  const v = useOwnerVoice.getState;

  if (priceConfirm) {
    return (
      <View style={[styles.price, shadow.lg]} testID="price-confirm">
        <Text style={styles.priceText}>
          {t('voice.confirmRate', {
            name: priceConfirm.name,
            old: formatINR(priceConfirm.old_price_paise),
            price: formatINR(priceConfirm.price_paise),
          })}
        </Text>
        <View style={styles.row}>
          <BigButton
            label={t('voice.no')}
            variant="ghost"
            size="compact"
            onPress={() => void v().answerPrice(false)}
            disabled={busy}
            style={styles.flex}
            testID="price-confirm-no"
          />
          <BigButton
            label={t('voice.yes')}
            icon="check"
            variant="success"
            size="compact"
            onPress={() => void v().answerPrice(true)}
            disabled={busy}
            style={styles.flex}
            testID="price-confirm-yes"
          />
        </View>
      </View>
    );
  }
  if (!proposal) return null;
  return (
    <ScrollView
      style={{ maxHeight: Math.round(height * maxHeightRatio) }}
      keyboardShouldPersistTaps="handled"
    >
      <ProductConfirmCard
        key={proposal.key}
        initial={proposal.draft}
        alternatives={proposal.alternatives}
        onPickAlternative={(id) => void v().pickAlternative(id)}
        onDraftChange={(d) => v().editProposal(d)}
        onConfirm={(input) => void v().confirmProduct(input)}
        onCancel={() => v().cancelProduct()}
        busy={busy}
        barcode={proposal.gtin}
        testID="voice-product-confirm"
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  price: {
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  priceText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: colors.text,
  },
  row: { flexDirection: 'row', gap: space.sm },
  flex: { flex: 1 },
});
