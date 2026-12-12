// Briefing card at the top of the owner counter (round 3, F6 / F7): Play / Stop and the text,
// in English, Tamil or Hindi. The numbers come from rpc get_briefing; the words from briefing.ts.
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import type { Language } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import {
  BigButton,
  colors,
  fontSize,
  Icon,
  PressableScale,
  radius,
  shadow,
  space,
  fonts,
  ms,
} from '@/ui';

import { LANGUAGE_NAMES, useT } from '@/lib/i18n';

import { buildBriefingScript } from './briefing';
import { useBriefingStore } from './briefingStore';
import { todaySummary, useToday } from './todayStore';

const LANG_LABEL: Record<Language, string> = LANGUAGE_NAMES;
const LANG_ORDER: Language[] = ['en', 'ta', 'hi'];

export interface BriefingCardProps {
  shopId: string;
  /** Unfolded shows the text; folded is one row with the Play button, so the bill stays in view. */
  open: boolean;
  onToggle(): void;
  /** One "Today's briefing ▶" row (after the first play of the day): tap to play or stop. */
  row?: boolean;
}

export function BriefingCard({ shopId, open, onToggle, row = false }: BriefingCardProps) {
  const status = useBriefingStore((s) => s.status);
  const briefing = useBriefingStore((s) => s.briefing);
  const error = useBriefingStore((s) => s.error);
  const lang = useBriefingStore((s) => s.lang);
  const playing = useBriefingStore((s) => s.playing);
  const notice = useBriefingStore((s) => s.notice);
  const t = useT();
  // Two plain selectors: a selector that builds a new object each time would re-render forever.
  const todayBills = useToday((s) => s.bills);
  const todayLoaded = useToday((s) => s.loaded);
  const today = todayLoaded ? todaySummary(todayBills) : null;

  // Fresh numbers every time the counter comes into view; speech stops when it leaves.
  useFocusEffect(
    useCallback(() => {
      void useBriefingStore.getState().load(shopId);
      return () => useBriefingStore.getState().stop();
    }, [shopId]),
  );

  const script = useMemo(
    () => (briefing ? buildBriefingScript(briefing, lang) : null),
    [briefing, lang],
  );
  const toggle = () => {
    const s = useBriefingStore.getState();
    if (s.playing) s.stop();
    else void s.play();
  };

  if (row) {
    return (
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={playing ? t('brief.stopA11y') : t('brief.playA11y')}
        onPress={toggle}
        disabled={!script && status !== 'error' && status !== 'idle'}
        to={0.98}
        style={[styles.row, shadow.sm]}
        testID="briefing-row"
      >
        <View style={[styles.rowPlay, playing && styles.rowStop]}>
          <Icon name={playing ? 'stop' : 'play'} size={22} color="#FFFFFF" strokeWidth={2.75} />
        </View>
        <View style={styles.rowTexts}>
          <Text style={styles.rowText} numberOfLines={1}>
            {t('brief.row')}
          </Text>
          {today ? (
            <Text style={styles.rowSub} numberOfLines={1}>
              {t('common.todaySummary', {
                bills: t.n('common.bill1', 'common.billN', today.count),
                total: formatINR(today.totalPaise),
              })}
            </Text>
          ) : null}
        </View>
        <Icon name="chevronRight" size={20} color={colors.textMuted} />
      </PressableScale>
    );
  }

  return (
    <View style={[styles.card, shadow.sm]} testID="briefing-card">
      <View style={styles.head}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={open ? t('brief.hide') : t('brief.show')}
          accessibilityState={{ expanded: open }}
          onPress={onToggle}
          to={0.98}
          style={styles.titleWrap}
        >
          <View style={styles.icon}>
            <Icon name="sparkle" size={20} color={colors.primaryDark} strokeWidth={2.5} />
          </View>
          <Text style={styles.title} numberOfLines={1}>
            {t('brief.title')}
          </Text>
          <View style={open ? styles.chevronOpen : undefined}>
            <Icon name="chevronRight" size={20} color={colors.textMuted} />
          </View>
        </PressableScale>
        <BigButton
          testID="briefing-play"
          label={playing ? t('brief.stop') : t('brief.play')}
          icon={playing ? 'stop' : 'play'}
          variant={playing ? 'danger' : 'primary'}
          size="compact"
          disabled={!script}
          onPress={toggle}
        />
      </View>

      {open ? (
        <View style={styles.body}>
          {script ? (
            <>
              <View style={styles.langs}>
                {LANG_ORDER.map((l) => (
                  <PressableScale
                    key={l}
                    accessibilityRole="button"
                    accessibilityLabel={t('brief.inLang', { lang: LANG_LABEL[l] })}
                    accessibilityState={{ selected: l === lang }}
                    onPress={() => useBriefingStore.getState().setLang(l)}
                    style={[styles.lang, l === lang && styles.langOn]}
                  >
                    <Text style={[styles.langText, l === lang && styles.langTextOn]}>
                      {LANG_LABEL[l]}
                    </Text>
                  </PressableScale>
                ))}
              </View>
              <Text style={styles.text} testID="briefing-text">
                {script.text}
              </Text>
              {notice ? <Text style={styles.notice}>{notice}</Text> : null}
              <Text style={styles.footnote}>{t('brief.footnote')}</Text>
            </>
          ) : status === 'error' ? (
            <Text style={styles.footnote} testID="briefing-error">
              {t('brief.unavailable')}
              {error ? ` (${error})` : ''}.
            </Text>
          ) : (
            <ActivityIndicator color={colors.primary} />
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    gap: space.sm + 4,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  titleWrap: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: ms(56) },
  row: {
    minHeight: ms(64),
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 4,
    paddingLeft: space.sm + 4,
    paddingRight: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  rowTexts: { flex: 1, minWidth: 0 },
  rowText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.text,
  },
  rowSub: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  rowPlay: {
    width: ms(48),
    height: ms(48),
    borderRadius: ms(24),
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowStop: { backgroundColor: colors.danger },
  icon: {
    width: ms(36),
    height: ms(36),
    borderRadius: radius.sm,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '900',
    color: colors.text,
    flexShrink: 1,
  },
  chevronOpen: { transform: [{ rotate: '90deg' }] },
  body: { gap: space.sm + 4 },
  langs: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  lang: {
    paddingHorizontal: space.md,
    minHeight: ms(56),
    justifyContent: 'center',
    borderRadius: ms(999),
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
  },
  langOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  langText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.text,
  },
  langTextOn: { color: '#FFFFFF' },
  text: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    lineHeight: ms(30),
    fontWeight: '600',
    color: colors.text,
  },
  notice: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.warn,
  },
  footnote: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: colors.textMuted,
    fontStyle: 'italic',
  },
});
