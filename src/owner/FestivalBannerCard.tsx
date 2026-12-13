// Slim festival reminder at the top of the counter (finale). Main line from the loaded briefing;
// "See items" opens the flagged list, "Done" marks the festival handled on this device and leaves a
// quieter "Next: …" line (own dismiss). Hidden when there is nothing to say or anything failed.
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, PressableScale, radius, space, ms } from '@/ui';

import { istDay, useBriefingStore } from './briefingStore';
import { festivalBannerView, useFestivalBanner } from './festivalBanner';

export function FestivalBanner({ shopId }: { shopId: string | null }) {
  const t = useT();
  const briefing = useBriefingStore((s) => s.briefing);
  const briefingShop = useBriefingStore((s) => s.shopId);
  const rows = useFestivalBanner((s) => s.rows);
  const handled = useFestivalBanner((s) => s.handled);
  const nextDismissed = useFestivalBanner((s) => s.nextDismissed);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    useFestivalBanner.getState().load(shopId, istDay());
  }, [shopId]);

  const view = useMemo(() => {
    try {
      return festivalBannerView({
        briefing: briefingShop === shopId ? briefing : null,
        rows,
        handled,
        nextDismissed,
        lang: t.lang,
        today: istDay(),
        t,
      });
    } catch {
      return { main: null, next: null };
    }
  }, [briefing, briefingShop, shopId, rows, handled, nextDismissed, t]);

  if (!shopId) return null;
  const { main, next } = view;

  if (main) {
    const top = main.items[0];
    return (
      <View style={styles.banner} testID="festival-banner" accessibilityRole="summary">
        <View style={styles.row}>
          <Icon name="calendar" size={20} color={colors.accent} strokeWidth={2.5} />
          <Text style={styles.text}>
            <Text style={styles.head}>{main.head}</Text>
            {' · '}
            {top ? t('fest.stockUp', { item: top.name, left: top.left, x: top.uplift }) : t('fest.stockFine')}
            {main.more > 0 ? <Text style={styles.more}> {t('fest.more', { n: main.more })}</Text> : null}
          </Text>
        </View>
        {open ? (
          <View style={styles.list} testID="festival-items">
            {main.items.map((it) => (
              <View key={it.name} style={styles.item}>
                <Text style={styles.itemName} numberOfLines={1}>
                  {it.name}
                </Text>
                <Text style={styles.itemMeta}>
                  {it.left} · {t('fest.soldRow', { x: it.uplift })}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <View style={styles.actions}>
          {main.items.length > 0 ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              onPress={() => setOpen((o) => !o)}
              style={styles.btn}
              testID="festival-see-items"
            >
              <Text style={styles.btnText}>{open ? t('fest.hideItems') : t('fest.seeItems')}</Text>
            </PressableScale>
          ) : null}
          <PressableScale
            accessibilityRole="button"
            onPress={() => {
              setOpen(false);
              useFestivalBanner.getState().done(main.key);
            }}
            style={[styles.btn, styles.btnDone]}
            testID="festival-done"
          >
            <Icon name="check" size={16} color={colors.onSecondary} strokeWidth={3} />
            <Text style={[styles.btnText, styles.btnDoneText]}>{t('common.done')}</Text>
          </PressableScale>
        </View>
      </View>
    );
  }

  if (next) {
    return (
      <View style={styles.next} testID="festival-next">
        <Icon name="calendar" size={16} color={colors.textMuted} strokeWidth={2.25} />
        <Text style={styles.nextText} numberOfLines={2}>
          {next.text}
        </Text>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('fest.hideNext')}
          onPress={() => useFestivalBanner.getState().dismissNext(next.key)}
          style={styles.x}
          testID="festival-next-dismiss"
        >
          <Icon name="x" size={16} color={colors.textMuted} strokeWidth={2.5} />
        </PressableScale>
      </View>
    );
  }
  return null;
}

const styles = StyleSheet.create({
  banner: {
    gap: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.terracotta,
  },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  text: { flex: 1, fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '600', color: colors.text },
  head: { fontWeight: '800', color: colors.accent },
  more: { fontWeight: '800', color: colors.accent },
  list: { gap: space.xs, paddingLeft: ms(28) },
  item: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: space.sm },
  itemName: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', color: colors.text, flexShrink: 1 },
  itemMeta: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '500', color: colors.textMuted },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, justifyContent: 'flex-end' },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: ms(40),
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  btnText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', color: colors.primaryDark },
  btnDone: { backgroundColor: colors.secondary, borderColor: colors.secondary },
  btnDoneText: { color: colors.onSecondary },
  next: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceAlt,
  },
  nextText: { flex: 1, fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '600', color: colors.textMuted },
  x: { width: ms(40), height: ms(40), alignItems: 'center', justifyContent: 'center' },
});
