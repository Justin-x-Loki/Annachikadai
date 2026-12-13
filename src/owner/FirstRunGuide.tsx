// "Try it" card on the counter (finale): three steps that tick themselves (guideStore), the example
// for the current step, a close button. "You're set" once all three are done, then gone for good.
import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { type MsgKey, useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, PressableScale, radius, space, ms } from '@/ui';

import { allDone, currentStep, GUIDE_STEPS, type GuideStep, useGuide, watchGuide } from './guideStore';

const LABEL: Record<GuideStep, MsgKey> = { billed: 'guide.billed', closed: 'guide.closed', paid: 'guide.paid' };
const EXAMPLE: Record<GuideStep, MsgKey> = { billed: 'guide.exBilled', closed: 'guide.exClosed', paid: 'guide.exPaid' };

export function FirstRunGuide({ shopId }: { shopId: string | null }) {
  const t = useT();
  const done = useGuide((s) => s.done);
  const hidden = useGuide((s) => s.hidden);

  useEffect(() => {
    useGuide.getState().load(shopId);
  }, [shopId]);
  useEffect(() => watchGuide(), []);

  if (hidden || !shopId) return null;
  const close = (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={t('guide.dismiss')}
      onPress={() => useGuide.getState().dismiss()}
      style={styles.close}
      testID="guide-dismiss"
    >
      <Icon name="x" size={18} color={colors.textMuted} strokeWidth={2.5} />
    </PressableScale>
  );

  if (allDone(done)) {
    return (
      <View style={[styles.card, styles.cardDone]} testID="first-run-guide-done">
        <Icon name="checkCircle" size={22} color={colors.primaryDark} strokeWidth={2.5} />
        <Text style={[styles.title, styles.flex]}>{t('guide.allSet')}</Text>
        {close}
      </View>
    );
  }

  const step = currentStep(done);
  return (
    <View style={styles.card} testID="first-run-guide">
      <View style={styles.head}>
        <Icon name="sparkle" size={20} color={colors.accent} strokeWidth={2.5} />
        <Text style={[styles.title, styles.flex]}>{t('guide.title')}</Text>
        {close}
      </View>
      {GUIDE_STEPS.map((k) => (
        <View key={k} style={styles.row} testID={`guide-step-${k}${done[k] ? '-done' : ''}`}>
          <View style={[styles.tick, done[k] && styles.tickOn]}>
            {done[k] ? <Icon name="check" size={14} color={colors.onPrimary} strokeWidth={3} /> : null}
          </View>
          <Text style={[styles.step, done[k] && styles.stepDone, k === step && styles.stepNow]}>{t(LABEL[k])}</Text>
        </View>
      ))}
      {step ? (
        <View style={styles.example}>
          <Icon name="mic" size={16} color={colors.onMint} strokeWidth={2.5} />
          <Text style={styles.exampleText} testID="guide-example">
            “{t(EXAMPLE[step])}”
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: {
    gap: space.xs + 2,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardDone: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: colors.mint },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '800', color: colors.text },
  close: { width: ms(40), height: ms(40), alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: ms(28) },
  tick: {
    width: ms(22),
    height: ms(22),
    borderRadius: ms(11),
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tickOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  step: { flex: 1, fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '600', color: colors.textMuted },
  stepNow: { color: colors.text, fontWeight: '800' },
  stepDone: { textDecorationLine: 'line-through' },
  example: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.mint,
  },
  exampleText: { flex: 1, fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.onMint },
});
