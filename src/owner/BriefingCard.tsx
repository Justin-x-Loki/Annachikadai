// Briefing card at the top of the owner counter (round 3, F6 / F7): Play / Stop and the text,
// in English, Tamil or Hindi. The numbers come from rpc get_briefing; the words from briefing.ts.
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import type { Language } from '@shared/contracts/types.ts';

import { BigButton, colors, fontSize, Icon, PressableScale, radius, shadow, space } from '@/ui';

import { BRIEFING_FOOTNOTE, buildBriefingScript } from './briefing';
import { useBriefingStore } from './briefingStore';

const LANG_LABEL: Record<Language, string> = { en: 'English', ta: 'தமிழ்', hi: 'हिंदी' };
const LANG_ORDER: Language[] = ['en', 'ta', 'hi'];

export interface BriefingCardProps {
  shopId: string;
  /** Unfolded shows the text; folded is one row with the Play button, so the bill stays in view. */
  open: boolean;
  onToggle(): void;
  /** One "Today's briefing ▶" row (after the first play of the day): tap to play or stop. */
  row?: boolean;
}

const ROW_LABEL: Record<Language, string> = { en: "Today's briefing", ta: 'இன்றைய நிலவரம் · Today', hi: 'आज का हिसाब · Today' };

export function BriefingCard({ shopId, open, onToggle, row = false }: BriefingCardProps) {
  const status = useBriefingStore((s) => s.status);
  const briefing = useBriefingStore((s) => s.briefing);
  const error = useBriefingStore((s) => s.error);
  const lang = useBriefingStore((s) => s.lang);
  const playing = useBriefingStore((s) => s.playing);
  const notice = useBriefingStore((s) => s.notice);

  // Fresh numbers every time the counter comes into view; speech stops when it leaves.
  useFocusEffect(
    useCallback(() => {
      void useBriefingStore.getState().load(shopId);
      return () => useBriefingStore.getState().stop();
    }, [shopId]),
  );

  const script = useMemo(() => (briefing ? buildBriefingScript(briefing, lang) : null), [briefing, lang]);
  const toggle = () => {
    const s = useBriefingStore.getState();
    if (s.playing) s.stop();
    else void s.play();
  };

  if (row) {
    return (
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Stop the briefing' : "Play today's briefing"}
        onPress={toggle}
        disabled={!script && status !== 'error' && status !== 'idle'}
        to={0.98}
        style={[styles.row, shadow.sm]}
        testID="briefing-row"
      >
        <Text style={styles.rowText} numberOfLines={1}>
          {ROW_LABEL[lang]}
        </Text>
        <View style={[styles.rowPlay, playing && styles.rowStop]}>
          <Icon name={playing ? 'stop' : 'play'} size={22} color="#FFFFFF" strokeWidth={2.75} />
        </View>
      </PressableScale>
    );
  }

  return (
    <View style={[styles.card, shadow.sm]} testID="briefing-card">
      <View style={styles.head}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={open ? 'Hide briefing' : 'Show briefing'}
          accessibilityState={{ expanded: open }}
          onPress={onToggle}
          to={0.98}
          style={styles.titleWrap}
        >
          <View style={styles.icon}>
            <Icon name="sparkle" size={20} color={colors.primaryDark} strokeWidth={2.5} />
          </View>
          <Text style={styles.title} numberOfLines={1}>
            Briefing
          </Text>
          <View style={open ? styles.chevronOpen : undefined}>
            <Icon name="chevronRight" size={20} color={colors.textMuted} />
          </View>
        </PressableScale>
        <BigButton
          testID="briefing-play"
          label={playing ? 'Stop' : 'Play'}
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
                    accessibilityLabel={`Briefing in ${LANG_LABEL[l]}`}
                    accessibilityState={{ selected: l === lang }}
                    onPress={() => useBriefingStore.getState().setLang(l)}
                    style={[styles.lang, l === lang && styles.langOn]}
                  >
                    <Text style={[styles.langText, l === lang && styles.langTextOn]}>{LANG_LABEL[l]}</Text>
                  </PressableScale>
                ))}
              </View>
              <Text style={styles.text} testID="briefing-text">
                {script.text}
              </Text>
              {notice ? <Text style={styles.notice}>{notice}</Text> : null}
              <Text style={styles.footnote}>{BRIEFING_FOOTNOTE}</Text>
            </>
          ) : status === 'error' ? (
            <Text style={styles.footnote} testID="briefing-error">
              Briefing is not available right now{error ? ` (${error})` : ''}.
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
  titleWrap: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 56 },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    paddingRight: space.xs,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  rowText: { flex: 1, fontSize: fontSize.small, fontWeight: '800', color: colors.text },
  rowPlay: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  rowStop: { backgroundColor: colors.danger },
  icon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: fontSize.base, fontWeight: '900', color: colors.text, flexShrink: 1 },
  chevronOpen: { transform: [{ rotate: '90deg' }] },
  body: { gap: space.sm + 4 },
  langs: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  lang: {
    paddingHorizontal: space.md,
    minHeight: 56,
    justifyContent: 'center',
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
  },
  langOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  langText: { fontSize: fontSize.small, fontWeight: '800', color: colors.text },
  langTextOn: { color: '#FFFFFF' },
  text: { fontSize: fontSize.base - 2, lineHeight: 30, fontWeight: '600', color: colors.text },
  notice: { fontSize: fontSize.small, fontWeight: '700', color: colors.warn },
  footnote: { fontSize: fontSize.small, color: colors.textMuted, fontStyle: 'italic' },
});
