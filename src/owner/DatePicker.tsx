// Month-grid date picker for the Bills tab: plain React Native (no native module), so it works the
// same on web, Android and iOS. Days after `max` cannot be picked. Mount it only while open: it
// starts on the month of `value`.
import { useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { addDaysYmd, ymdToDate } from '@/lib/billDay';
import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, PressableScale, radius, shadow, space } from '@/ui';

export interface DatePickerProps {
  value: string;
  max: string;
  /** Days before this cannot be picked (supply ETA: from today). */
  min?: string;
  /** The day ringed as "today" (default: max, the Bills tab's today). */
  today?: string;
  locale: string;
  onPick(day: string): void;
  onClose(): void;
}

function monthOf(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

function shiftMonth(first: string, n: number): string {
  const y = Number(first.slice(0, 4));
  const m = Number(first.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${yy}-${String(mm + 1).padStart(2, '0')}-01`;
}

/** Six weeks of YYYY-MM-DD (Sunday first) covering the month that starts on `first`. */
export function monthGrid(first: string): string[] {
  const start = addDaysYmd(first, -ymdToDate(first).getUTCDay());
  return Array.from({ length: 42 }, (_, i) => addDaysYmd(start, i));
}

export function DatePicker({ value, max, min, today: todayYmd, locale, onPick, onClose }: DatePickerProps) {
  const t = useT();
  const [month, setMonth] = useState(() => monthOf(value));

  const days = useMemo(() => monthGrid(month), [month]);
  const weekdays = useMemo(
    () =>
      days
        .slice(0, 7)
        .map((d) =>
          ymdToDate(d).toLocaleDateString(locale, { weekday: 'narrow', timeZone: 'UTC' }),
        ),
    [days, locale],
  );
  const title = ymdToDate(month).toLocaleDateString(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const canNext = shiftMonth(month, 1) <= max;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={t('common.cancel')}>
        <Pressable style={[styles.sheet, shadow.lg]} onPress={() => {}} testID="bills-date-picker">
          <View style={styles.head}>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('bills.prevMonth')}
              onPress={() => setMonth((m) => shiftMonth(m, -1))}
              style={styles.navBtn}
            >
              <Icon name="chevronLeft" size={24} color={colors.primaryDark} strokeWidth={2.75} />
            </PressableScale>
            <Text style={styles.title}>{title}</Text>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('bills.nextMonth')}
              accessibilityState={{ disabled: !canNext }}
              disabled={!canNext}
              onPress={() => setMonth((m) => shiftMonth(m, 1))}
              style={[styles.navBtn, !canNext && styles.off]}
            >
              <Icon name="chevronRight" size={24} color={colors.primaryDark} strokeWidth={2.75} />
            </PressableScale>
          </View>
          <View style={styles.row}>
            {weekdays.map((w, i) => (
              <Text key={i} style={styles.weekday}>
                {w}
              </Text>
            ))}
          </View>
          <View style={styles.grid}>
            {days.map((d) => {
              const inMonth = d.slice(0, 7) === month.slice(0, 7);
              const future = d > max || (min !== undefined && d < min);
              const selected = d === value;
              const today = d === (todayYmd ?? max);
              return (
                <Pressable
                  key={d}
                  accessibilityRole="button"
                  accessibilityLabel={ymdToDate(d).toLocaleDateString(locale, {
                    dateStyle: 'full',
                    timeZone: 'UTC',
                  })}
                  accessibilityState={{ selected, disabled: future }}
                  disabled={future}
                  onPress={() => onPick(d)}
                  style={styles.cell}
                  testID={`bills-day-${d}`}
                >
                  <View
                    style={[
                      styles.dayDot,
                      today && styles.dayToday,
                      selected && styles.daySelected,
                    ]}
                  >
                    <Text
                      style={[
                        styles.dayText,
                        !inMonth && styles.dayOut,
                        future && styles.dayFuture,
                        selected && styles.dayTextSelected,
                      ]}
                    >
                      {Number(d.slice(8))}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const CELL = 48;

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(8, 58, 68, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.md,
  },
  sheet: {
    width: '100%',
    maxWidth: CELL * 7 + space.md * 2,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: space.md,
    gap: space.sm,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  navBtn: {
    width: CELL,
    height: CELL,
    borderRadius: CELL / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
  },
  off: { opacity: 0.35 },
  title: {
    flex: 1,
    textAlign: 'center',
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: colors.text,
  },
  row: { flexDirection: 'row' },
  weekday: {
    flex: 1,
    textAlign: 'center',
    fontFamily: fonts.body,
    fontSize: fontSize.small - 2,
    fontWeight: '700',
    color: colors.textMuted,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, height: CELL, alignItems: 'center', justifyContent: 'center' },
  dayDot: {
    width: CELL - 6,
    height: CELL - 6,
    borderRadius: (CELL - 6) / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayToday: { borderWidth: 2, borderColor: colors.primary },
  daySelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  dayText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  dayOut: { color: colors.textMuted, opacity: 0.55 },
  dayFuture: { color: colors.border },
  dayTextSelected: { color: colors.onPrimary },
});
